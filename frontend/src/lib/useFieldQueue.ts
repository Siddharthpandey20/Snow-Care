import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { isLinkRefusal, markRefused, storedLink } from "./fieldLink";
import { backoffMs, counts, createObservation, discardUnsent, IdbStore, MemoryQueueStore, type ObservationInput, type QueueStore, reporterId, retarget, type Sender, syncPending } from "./offline";
import type { LocalObservation, SessionView } from "./types";

let shared: QueueStore | null = null;
export function queueStore(): QueueStore {
  if (!shared) shared = typeof indexedDB !== "undefined" ? new IdbStore() : new MemoryQueueStore();
  return shared;
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}

/**
 * Field-report queue: save locally first, upload when possible.
 * `onSessionUpdate` receives the session view returned by a successful upload
 * for the operation currently open on this device.
 */
export function useFieldQueue(sessionId: string | null, online: boolean, onSessionUpdate: (s: SessionView) => void,
  onLinkRefused?: (op: string, code: string) => void) {
  const store = queueStore();
  const [records, setRecords] = useState<LocalObservation[]>([]);
  const [reporter, setReporter] = useState<string>("");
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<{ at: string; synced: number; failed: number; networkError: boolean } | null>(null);
  const failures = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const running = useRef(false);
  /** A send asked for while one is running (a report saved mid-upload): run once more when it ends. */
  const again = useRef(false);
  const updateRef = useRef(onSessionUpdate);
  updateRef.current = onSessionUpdate;
  const refusedRef = useRef(onLinkRefused);
  refusedRef.current = onLinkRefused;
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;

  const reload = useCallback(async () => setRecords(await store.all()), [store]);

  useEffect(() => {
    void reload();
    void reporterId(store).then(setReporter);
  }, [store, reload]);

  const sync = useCallback(async () => {
    if (running.current) { again.current = true; return; }
    again.current = false;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    running.current = true;
    setSyncing(true);
    let latest: SessionView | null = null;
    const send: Sender = async (sid, payloads) => {
      // An operation opened from a field link is reached only through the link's route, even after the server
      // refused the key: the refusal keeps the reports pending instead of sending them another way.
      const link = storedLink(sid);
      try {
        const r = link ? await api.fieldSubmit(sid, link.key, payloads) : await api.submitObservations(sid, payloads);
        if (sid === sessionRef.current) latest = r.session;
        return r.results;
      } catch (e) {
        if (e instanceof ApiError && link && isLinkRefusal(e.code)) {
          markRefused(sid, e.code);
          refusedRef.current?.(sid, e.code);
        }
        if (e instanceof ApiError) throw { status: e.status, message: e.message };
        throw { status: 0, message: String(e) };
      }
    };
    try {
      const out = await syncPending(store, send, sessionRef.current);
      setLastSync({ at: new Date().toISOString(), synced: out.synced, failed: out.failed, networkError: out.networkError });
      if (latest) updateRef.current(latest);
      if (timer.current) clearTimeout(timer.current);
      if (out.networkError) {
        failures.current += 1;
        timer.current = setTimeout(() => void sync(), backoffMs(failures.current));
      } else {
        failures.current = 0;
      }
    } finally {
      running.current = false;
      setSyncing(false);
      await reload();
      if (again.current) void syncRef.current();
    }
  }, [store, reload]);
  const syncRef = useRef(sync);
  syncRef.current = sync;

  // Retry when the connection returns or the operation changes.
  useEffect(() => {
    if (online) {
      failures.current = 0;
      void sync();
    }
  }, [online, sessionId, sync]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const add = useCallback(
    async (input: ObservationInput) => {
      const rec = createObservation(input, reporter || (await reporterId(store)), sessionRef.current);
      await store.put(rec); // persisted before any network attempt
      await reload();
      void sync();
      return rec;
    },
    [store, reporter, reload, sync],
  );

  const resend = useCallback(
    async (recs: LocalObservation[]) => {
      if (!sessionRef.current) return 0;
      const n = await retarget(store, recs, sessionRef.current);
      await reload();
      void sync();
      return n;
    },
    [store, reload, sync],
  );

  /** Delete a report saved by mistake, only if it was never sent and no upload is running. */
  const discard = useCallback(
    async (id: string) => {
      if (running.current) return false;
      const ok = await discardUnsent(store, id);
      await reload();
      return ok;
    },
    [store, reload],
  );

  return { records, counts: counts(records), reporter, syncing, lastSync, add, sync, resend, discard };
}

// ------------------------------------------------------------------ last-known state for offline reloads
export interface Snapshot {
  session: SessionView;
  savedAt: string;
}

export async function saveSnapshot(session: SessionView) {
  await queueStore().setMeta("snapshot", { session, savedAt: new Date().toISOString() } satisfies Snapshot);
}

export async function loadSnapshot(): Promise<Snapshot | undefined> {
  return queueStore().getMeta<Snapshot>("snapshot");
}

export type { ObservationInput };
