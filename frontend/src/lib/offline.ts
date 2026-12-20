// Offline-first field observations.
//
// Observations are written to IndexedDB first and uploaded later. Each record
// carries a UUID generated on the device; the API treats a repeated upload of
// the same UUID as a duplicate, so retries can never create a second record.
// Records are never deleted by the sync logic: a record the server refuses is
// kept with sync_state "failed" and the server's reason. The only deletion is
// the field worker's own, of a report that has never been sent (discardUnsent).

import type { LocalObservation, ObservationPayload, SyncResult } from "./types";

export interface QueueStore {
  put(record: LocalObservation): Promise<void>;
  delete(id: string): Promise<void>;
  all(): Promise<LocalObservation[]>;
  getMeta<T>(key: string): Promise<T | undefined>;
  setMeta(key: string, value: unknown): Promise<void>;
}

// ------------------------------------------------------------------ IndexedDB
const DB_NAME = "snowcare";
const DB_VERSION = 1;

function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export class IdbStore implements QueueStore {
  private db: Promise<IDBDatabase>;

  constructor(factory: IDBFactory = indexedDB) {
    this.db = new Promise((resolve, reject) => {
      const open = factory.open(DB_NAME, DB_VERSION);
      open.onupgradeneeded = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains("observations")) db.createObjectStore("observations", { keyPath: "id" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
  }

  private async tx(store: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.db).transaction(store, mode).objectStore(store);
  }

  async put(record: LocalObservation): Promise<void> {
    await promisify((await this.tx("observations", "readwrite")).put(record));
  }

  async delete(id: string): Promise<void> {
    await promisify((await this.tx("observations", "readwrite")).delete(id));
  }

  async all(): Promise<LocalObservation[]> {
    const rows = await promisify((await this.tx("observations", "readonly")).getAll());
    return (rows as LocalObservation[]).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await promisify((await this.tx("meta", "readonly")).get(key))) as T | undefined;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await promisify((await this.tx("meta", "readwrite")).put(value, key));
  }
}

/** In-memory store with the same contract, for tests and for browsers without IndexedDB. */
export class MemoryQueueStore implements QueueStore {
  records = new Map<string, LocalObservation>();
  meta = new Map<string, unknown>();
  async put(record: LocalObservation) {
    this.records.set(record.id, structuredClone(record));
  }
  async delete(id: string) {
    this.records.delete(id);
  }
  async all() {
    return [...this.records.values()].map((r) => structuredClone(r)).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  }
  async getMeta<T>(key: string) {
    return this.meta.get(key) as T | undefined;
  }
  async setMeta(key: string, value: unknown) {
    this.meta.set(key, structuredClone(value));
  }
}

// ------------------------------------------------------------------ records
export function uuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** A short, random, non-personal reporter code kept on this device (e.g. FW-7KQ2). */
export async function reporterId(store: QueueStore): Promise<string> {
  const existing = await store.getMeta<string>("reporter_id");
  if (existing) return existing;
  const b = new Uint8Array(4);
  crypto.getRandomValues(b);
  const id = `FW-${[...b].map((x) => ALPHABET[x % ALPHABET.length]).join("")}`;
  await store.setMeta("reporter_id", id);
  return id;
}

export interface ObservationInput {
  segment_id: string;
  condition: ObservationPayload["condition"];
  snow_depth_range: ObservationPayload["snow_depth_range"];
  machine_passable: ObservationPayload["machine_passable"];
  note: string | null;
  hazards?: ObservationPayload["hazards"];
  observed_at?: Date;
}

export function createObservation(input: ObservationInput, reporter: string, sessionId: string | null, now = new Date()): LocalObservation {
  const observed = input.observed_at ?? now;
  return {
    id: uuid(),
    segment_id: input.segment_id,
    condition: input.condition,
    snow_depth_range: input.snow_depth_range,
    machine_passable: input.machine_passable,
    note: input.note?.trim() ? input.note.trim() : null,
    ...(input.hazards?.length ? { hazards: [...new Set(input.hazards)].sort() } : {}),
    reporter_id: reporter,
    observed_at: observed.toISOString(),
    created_at: now.toISOString(),
    source_type: "field_device",
    session_id: sessionId,
    sync_state: "pending",
    attempts: 0,
    last_error: null,
    synced_at: null,
  };
}

export function toPayload(r: LocalObservation): ObservationPayload {
  return {
    id: r.id,
    segment_id: r.segment_id,
    condition: r.condition,
    snow_depth_range: r.snow_depth_range,
    machine_passable: r.machine_passable,
    note: r.note,
    ...(r.hazards?.length ? { hazards: r.hazards } : {}),
    reporter_id: r.reporter_id,
    observed_at: r.observed_at,
    created_at: r.created_at,
    source_type: r.source_type,
  };
}

// ------------------------------------------------------------------ sync
export const BATCH = 50;

/** Retry delay after `failures` consecutive network failures: 2 s, 4 s, 8 s … capped at 60 s. */
export function backoffMs(failures: number): number {
  return Math.min(60_000, 2_000 * 2 ** Math.max(0, failures - 1));
}

export interface SendError {
  status: number; // 0 = network unreachable
  message: string;
}

export type Sender = (sessionId: string, payloads: ObservationPayload[]) => Promise<SyncResult[]>;

export interface SyncOutcome {
  attempted: number;
  synced: number;
  failed: number;
  networkError: boolean;
  sessions: string[];
}

function isSendError(e: unknown): e is SendError {
  return typeof e === "object" && e !== null && "status" in e && typeof (e as SendError).status === "number";
}

/**
 * Upload pending observations, at most BATCH per request, grouped by session.
 * A network failure stops the run and leaves records pending; a server refusal
 * marks only the refused records failed. Records without a session are
 * attached to `currentSessionId` (the operation open on this device).
 */
export async function syncPending(store: QueueStore, send: Sender, currentSessionId: string | null, now = () => new Date()): Promise<SyncOutcome> {
  const out: SyncOutcome = { attempted: 0, synced: 0, failed: 0, networkError: false, sessions: [] };
  const pending = (await store.all()).filter((r) => r.sync_state === "pending");
  const groups = new Map<string, LocalObservation[]>();
  for (const r of pending) {
    const sid = r.session_id ?? currentSessionId;
    if (!sid) continue; // nowhere to send it yet; stays pending
    if (!r.session_id) {
      r.session_id = sid;
      await store.put(r);
    }
    groups.set(sid, [...(groups.get(sid) ?? []), r]);
  }
  for (const [sid, records] of groups) {
    for (let i = 0; i < records.length; i += BATCH) {
      const batch = records.slice(i, i + BATCH);
      out.attempted += batch.length;
      let results: SyncResult[];
      try {
        results = await send(sid, batch.map(toPayload));
      } catch (e) {
        const err: SendError = isSendError(e) ? e : { status: 0, message: String(e) };
        for (const r of batch) {
          r.attempts += 1;
          r.last_error = err.message;
          if (err.status === 404) {
            r.sync_state = "failed"; // the operation no longer exists on the server
            r.failure_code = SESSION_MISSING;
            out.failed += 1;
          }
          await store.put(r);
        }
        if (err.status === 0 || err.status >= 500) {
          out.networkError = true;
          return out;
        }
        continue;
      }
      const byId = new Map(results.map((x) => [x.id, x]));
      for (const r of batch) {
        const res = byId.get(r.id);
        r.attempts += 1;
        if (res && (res.status === "created" || res.status === "duplicate")) {
          r.sync_state = "synced";
          r.synced_at = now().toISOString();
          r.last_error = null;
          out.synced += 1;
        } else if (res) {
          r.sync_state = "failed";
          r.last_error = res.message ?? res.code ?? "rejected by server";
          r.failure_code = res.code ?? "rejected";
          out.failed += 1;
        } else {
          r.last_error = "no result returned; will retry";
        }
        await store.put(r);
      }
      if (!out.sessions.includes(sid)) out.sessions.push(sid);
    }
  }
  return out;
}

export const SESSION_MISSING = "session_missing";

/**
 * Records refused only because their operation no longer exists (e.g. expired) and whose road
 * segment exists in the operation now open. Records refused for their content are never offered.
 */
export function retargetable(records: LocalObservation[], currentSessionId: string | null, segmentIds: Set<string>): LocalObservation[] {
  if (!currentSessionId) return [];
  return records.filter(
    (r) => r.sync_state === "failed" && r.failure_code === SESSION_MISSING && r.session_id !== currentSessionId && segmentIds.has(r.segment_id),
  );
}

/** Explicit, operator-initiated: move such records to the current operation and queue them again. */
export async function retarget(store: QueueStore, records: LocalObservation[], sessionId: string): Promise<number> {
  let n = 0;
  for (const r of records) {
    if (r.sync_state !== "failed" || r.failure_code !== SESSION_MISSING) continue;
    r.previous_session_ids = [...(r.previous_session_ids ?? []), ...(r.session_id ? [r.session_id] : [])];
    r.session_id = sessionId;
    r.sync_state = "pending";
    r.last_error = null;
    r.failure_code = null;
    await store.put(r);
    n += 1;
  }
  return n;
}

/**
 * A report the phone has never tried to send. Only these can be deleted: once a send was attempted the server
 * may have stored it even if the answer was lost, and deleting the phone's copy would hide that.
 */
export function discardable(r: LocalObservation): boolean {
  return r.sync_state === "pending" && r.attempts === 0;
}

/** The field worker deletes a report saved by mistake. Refused (false) unless it was never sent. */
export async function discardUnsent(store: QueueStore, id: string): Promise<boolean> {
  const r = (await store.all()).find((x) => x.id === id);
  if (!r || !discardable(r)) return false;
  await store.delete(id);
  return true;
}

/**
 * The reports to list on the phone, newest first: the latest `limit`, plus every report not yet received by the
 * server (waiting or refused), however old, so a refusal and its reason never scroll out of reach.
 */
export function visibleReports(records: LocalObservation[], limit: number): LocalObservation[] {
  return [...records].reverse().filter((r, i) => i < limit || r.sync_state !== "synced");
}

export function counts(records: LocalObservation[]) {
  return {
    pending: records.filter((r) => r.sync_state === "pending").length,
    failed: records.filter((r) => r.sync_state === "failed").length,
    synced: records.filter((r) => r.sync_state === "synced").length,
  };
}

/** Age in minutes of an ISO timestamp relative to `now` (never negative). */
export function ageMin(iso: string, now = new Date()): number {
  return Math.max(0, (now.getTime() - new Date(iso).getTime()) / 60000);
}

export function freshnessOf(age: number, freshMin: number, staleMin: number): "fresh" | "aging" | "stale" {
  if (age <= freshMin) return "fresh";
  if (age <= staleMin) return "aging";
  return "stale";
}
