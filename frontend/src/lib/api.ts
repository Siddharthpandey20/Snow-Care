import { accessToken, signedOutByServer, type AuthConfig } from "./auth";
import type { Comparison, ObservationPayload, Recommendations, ScenarioSummary, SensitivityReport, SessionEdits, WhatIfReport, SessionView, SyncResult } from "./types";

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

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let resp: Response;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const token = await accessToken(); // null unless sign-in is configured and the user is signed in
  if (token) headers.authorization = `Bearer ${token}`;
  try {
    resp = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "network_error", "Cannot reach the SnowCare API. Check your connection and try again.");
  }
  const text = await resp.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(resp.status, "bad_response", `Unexpected response from the API (HTTP ${resp.status}).`);
  }
  if (!resp.ok) {
    if (resp.status === 401) signedOutByServer();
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
    request<WhatIfReport>("GET", `/api/sessions/${id}/whatif${machineId ? `?machine_id=${encodeURIComponent(machineId)}` : ""}`),
  sensitivity: (id: string, machineId?: string) =>
    request<SensitivityReport>("GET", `/api/sessions/${id}/sensitivity${machineId ? `?machine_id=${encodeURIComponent(machineId)}` : ""}`),
};
