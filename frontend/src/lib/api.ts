import { accessToken, signedOutByServer, type AuthConfig } from "./auth";
import type { FieldLinkInfo } from "./types";
import type { Comparison, ObservationPayload, Recommendations, ScenarioSummary, SensitivityReport, SessionEdits, WhatIfReport, SessionView, SyncResult, VersionChange } from "./types";

export const FIELD_KEY_HEADER = "x-snowcare-field-key";

/** Request time limits. API Gateway stops a request at 30 s, so waiting longer than that gains nothing. */
// `analysis`: on-demand computations the operator asked for (sensitivity, what-if). They can legitimately take
// longer than a read on a large network, so they wait as long as the API itself allows (API Gateway: 30 s).
export const TIMEOUT_MS = { read: 20_000, write: 30_000, analysis: 29_000 };

// Same-origin by default (CloudFront routes /api to API Gateway; Vite proxies it in dev).
const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown, fieldKey?: string, timeoutMs?: number): Promise<T> {
  let resp: Response;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (fieldKey) {
    headers[FIELD_KEY_HEADER] = fieldKey; // a field link's key, never a sign-in token
  } else {
    const token = await accessToken(); // null unless sign-in is configured and the user is signed in
    if (token) headers.authorization = `Bearer ${token}`;
  }
  // A weak signal often means requests that neither succeed nor fail. Give up after a bound, so the
  // page can fall back to its saved copy and the report queue can retry (uploads are idempotent by id).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs ?? (method === "GET" ? TIMEOUT_MS.read : TIMEOUT_MS.write));
  let text: string;
  try {
    resp = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    text = await resp.text();
  } catch {
    if (controller.signal.aborted) {
      throw new ApiError(0, "timeout", "The SnowCare server did not answer in time. If you were changing something, reload to check whether it was recorded before trying again.");
    }
    throw new ApiError(0, "network_error", "Cannot reach the SnowCare API. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(resp.status, "bad_response", `Unexpected response from the API (HTTP ${resp.status}).`);
  }
  if (!resp.ok) {
    if (resp.status === 401 && !fieldKey) signedOutByServer();
    const err = (data as { error?: { code?: string; message?: string; details?: Record<string, unknown> } }).error;
    throw new ApiError(resp.status, err?.code ?? "http_error", err?.message ?? `HTTP ${resp.status}`, err?.details ?? {});
  }
  return data as T;
}

export const api = {
  health: () => request<{ status: string; store: string; comparison_runner: string; scenario_source: string; auth?: AuthConfig }>("GET", "/health"),
  scenarios: () => request<{ scenarios: ScenarioSummary[] }>("GET", "/api/scenarios"),
  createSession: (scenarioId: string, edits?: SessionEdits) =>
    request<SessionView>("POST", `/api/scenarios/${encodeURIComponent(scenarioId)}/sessions`, edits ?? {}),
  session: (id: string) => request<SessionView>("GET", `/api/sessions/${id}`),
  /** Only the operation's version: what the console polls to notice someone else's change. */
  sessionVersion: (id: string, since?: number) =>
    request<{ id: string; version: number; changes?: VersionChange[]; more_changes?: number }>(
      "GET", `/api/sessions/${id}/version${since === undefined ? "" : `?since=${since}`}`),
  recommendations: (id: string, machineId?: string) =>
    request<Recommendations>(
      "GET",
      `/api/sessions/${id}/recommendations?limit=8${machineId ? `&machine_id=${encodeURIComponent(machineId)}` : ""}`,
    ),
  approve: (id: string, b: { machine_id: string; segment_id: string; state_version: number }) =>
    request<{ session: SessionView }>("POST", `/api/sessions/${id}/approve`, b),
  override: (id: string, b: { machine_id: string; segment_id: string; reason: string; state_version: number }) =>
    request<{ session: SessionView }>("POST", `/api/sessions/${id}/override`, b),
  reject: (id: string, b: { machine_id: string; segment_id: string; reason: string; state_version: number }) =>
    request<{ session: SessionView }>("POST", `/api/sessions/${id}/reject`, b),
  complete: (id: string, b: { action_id: string; state_version: number; actual_total_min?: number }) =>
    request<{ session: SessionView; newly_accessible: string[] }>("POST", `/api/sessions/${id}/complete`, b),
  simulate: (id: string) => request<{ runner: string; comparison: Comparison }>("POST", `/api/sessions/${id}/simulate`),
  submitObservations: (id: string, observations: ObservationPayload[]) =>
    request<{ results: SyncResult[]; session: SessionView }>("POST", `/api/sessions/${id}/observations`, { observations }),
  resolve: (id: string, segmentId: string, b: { status: "open" | "blocked" | "unknown" | "restricted"; reason: string; state_version: number; snow_depth_m?: number; observation_ids?: string[] }) =>
    request<{ session: SessionView; newly_accessible: string[]; lost_access: string[] }>("POST", `/api/sessions/${id}/segments/${encodeURIComponent(segmentId)}/resolve`, b),
  machineAvailability: (id: string, machineId: string, b: { available: boolean; reason: string; state_version: number }) =>
    request<{ session: SessionView; aborted_action: string | null }>("POST", `/api/sessions/${id}/machines/${encodeURIComponent(machineId)}/availability`, b),
  whatif: (id: string, machineId?: string) =>
    request<WhatIfReport>("GET", `/api/sessions/${id}/whatif${machineId ? `?machine_id=${encodeURIComponent(machineId)}` : ""}`,
      undefined, undefined, TIMEOUT_MS.analysis),
  sensitivity: (id: string, machineId?: string) =>
    request<SensitivityReport>("GET", `/api/sessions/${id}/sensitivity${machineId ? `?machine_id=${encodeURIComponent(machineId)}` : ""}`,
      undefined, undefined, TIMEOUT_MS.analysis),
  createFieldLink: (id: string, b: { label: string; hours: number; segments?: string[] }) =>
    request<{ link: FieldLinkInfo; token: string; session: SessionView }>("POST", `/api/sessions/${id}/field-links`, b),
  revokeFieldLink: (id: string, linkId: string) =>
    request<{ link: FieldLinkInfo; session: SessionView }>("POST", `/api/sessions/${id}/field-links/${encodeURIComponent(linkId)}/revoke`),
  /** The road-only view a field link opens (no medical requirements, decisions or history). */
  fieldSession: (op: string, key: string) => request<SessionView>("GET", `/api/field/${encodeURIComponent(op)}`, undefined, key),
  fieldSubmit: (op: string, key: string, observations: ObservationPayload[]) =>
    request<{ results: SyncResult[]; session: SessionView }>("POST", `/api/field/${encodeURIComponent(op)}/observations`, { observations }, key),
};
