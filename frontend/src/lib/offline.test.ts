import { describe, expect, it } from "vitest";
import { ageMin, backoffMs, BATCH, counts, createObservation, discardable, discardUnsent, freshnessOf, MemoryQueueStore, reporterId, retarget, retargetable, SESSION_MISSING, syncPending, toPayload, uuid, visibleReports } from "./offline";
import type { ObservationPayload, SyncResult } from "./types";

const input = { segment_id: "KUP-011", condition: "blocked" as const, snow_depth_range: "30-60" as const, machine_passable: "no" as const, note: " drift " };

/** A fake server with the API's idempotency rules. */
function fakeServer() {
  const stored = new Map<string, string>();
  let calls = 0;
  let down = false;
  const send = async (_sid: string, payloads: ObservationPayload[]): Promise<SyncResult[]> => {
    calls += 1;
    if (down) throw { status: 0, message: "offline" };
    return payloads.map((p) => {
      const body = JSON.stringify(p);
      if (p.segment_id === "KUP-999") return { id: p.id, status: "rejected", code: "unknown_segment", message: "segment KUP-999 is not in this scenario" };
      const prev = stored.get(p.id);
      if (prev === undefined) {
        stored.set(p.id, body);
        return { id: p.id, status: "created" };
      }
      return prev === body ? { id: p.id, status: "duplicate" } : { id: p.id, status: "rejected", code: "id_conflict" };
    });
  };
  return { send, stored, setDown: (v: boolean) => (down = v), calls: () => calls };
}

describe("observation records", () => {
  it("generates RFC 4122 v4 ids and a stable non-personal reporter code", async () => {
    expect(uuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const store = new MemoryQueueStore();
    const a = await reporterId(store);
    expect(a).toMatch(/^FW-[A-Z2-9]{4}$/);
    expect(await reporterId(store)).toBe(a);
  });

  it("creates a pending record and strips local fields from the payload", () => {
    const r = createObservation(input, "FW-TEST", "s1", new Date("2026-12-20T05:00:00Z"));
    expect(r.sync_state).toBe("pending");
    expect(r.note).toBe("drift");
    expect(r.observed_at).toBe("2026-12-20T05:00:00.000Z");
    const p = toPayload(r);
    expect(Object.keys(p).sort()).toEqual(
      ["created_at", "id", "machine_passable", "note", "observed_at", "reporter_id", "segment_id", "snow_depth_range", "source_type", "condition"].sort(),
    );
  });
});

describe("offline queue sync", () => {
  it("keeps records pending while offline, then syncs them once without duplicates", async () => {
    const store = new MemoryQueueStore();
    const server = fakeServer();
    server.setDown(true);
    await store.put(createObservation(input, "FW-TEST", "s1"));
    await store.put(createObservation({ ...input, segment_id: "KUP-013" }, "FW-TEST", "s1"));

    const offline = await syncPending(store, server.send, "s1");
    expect(offline.networkError).toBe(true);
    expect(counts(await store.all())).toEqual({ pending: 2, failed: 0, synced: 0 });
    expect((await store.all())[0].attempts).toBe(1);

    server.setDown(false);
    const online = await syncPending(store, server.send, "s1");
    expect(online).toMatchObject({ synced: 2, failed: 0, networkError: false, sessions: ["s1"] });
    expect(counts(await store.all())).toEqual({ pending: 0, failed: 0, synced: 2 });
    expect(server.stored.size).toBe(2);

    // Running sync again sends nothing.
    const before = server.calls();
    await syncPending(store, server.send, "s1");
    expect(server.calls()).toBe(before);
  });

  it("treats a lost response as safe to retry (server reports duplicate)", async () => {
    const store = new MemoryQueueStore();
    const server = fakeServer();
    const r = createObservation(input, "FW-TEST", "s1");
    await store.put(r);
    await server.send("s1", [toPayload(r)]); // uploaded, but the device never saw the reply
    const out = await syncPending(store, server.send, "s1");
    expect(out.synced).toBe(1);
    expect(server.stored.size).toBe(1);
  });

  it("marks only refused records failed and never deletes them", async () => {
    const store = new MemoryQueueStore();
    const server = fakeServer();
    await store.put(createObservation(input, "FW-TEST", "s1"));
    await store.put(createObservation({ ...input, segment_id: "KUP-999" }, "FW-TEST", "s1"));
    await syncPending(store, server.send, "s1");
    const all = await store.all();
    expect(all).toHaveLength(2);
    const bad = all.find((x) => x.segment_id === "KUP-999")!;
    expect(bad.sync_state).toBe("failed");
    expect(bad.last_error).toContain("KUP-999");
  });

  it("attaches session-less records to the current operation and leaves them if there is none", async () => {
    const store = new MemoryQueueStore();
    const server = fakeServer();
    await store.put(createObservation(input, "FW-TEST", null));
    expect((await syncPending(store, server.send, null)).attempted).toBe(0);
    expect(counts(await store.all()).pending).toBe(1);
    await syncPending(store, server.send, "s9");
    const [r] = await store.all();
    expect(r.session_id).toBe("s9");
    expect(r.sync_state).toBe("synced");
  });

  it("marks records failed when their operation no longer exists (404)", async () => {
    const store = new MemoryQueueStore();
    await store.put(createObservation(input, "FW-TEST", "gone"));
    const out = await syncPending(store, async () => { throw { status: 404, message: "unknown session gone" }; }, "s1");
    expect(out.failed).toBe(1);
    expect((await store.all())[0].sync_state).toBe("failed");
    expect((await store.all())[0].failure_code).toBe(SESSION_MISSING);
  });

  it("re-sends records of an expired operation only when asked, keeping where they came from", async () => {
    const store = new MemoryQueueStore();
    await store.put(createObservation(input, "FW-TEST", "gone"));
    await syncPending(store, async () => { throw { status: 404, message: "unknown session gone" }; }, "s1");
    const segs = new Set([input.segment_id]);
    expect(retargetable(await store.all(), "s1", segs)).toHaveLength(1);
    expect(retargetable(await store.all(), "s1", new Set(["OTHER"]))).toHaveLength(0); // segment not in this operation
    expect(retargetable(await store.all(), null, segs)).toHaveLength(0);
    expect(await retarget(store, retargetable(await store.all(), "s1", segs), "s1")).toBe(1);
    const server = fakeServer();
    await syncPending(store, server.send, "s1");
    const [r] = await store.all();
    expect(r.sync_state).toBe("synced");
    expect(r.session_id).toBe("s1");
    expect(r.previous_session_ids).toEqual(["gone"]);
  });

  it("never offers records refused for their content", async () => {
    const store = new MemoryQueueStore();
    await store.put(createObservation(input, "FW-TEST", "s1"));
    await syncPending(store, async (_s, p) => p.map((x) => ({ id: x.id, status: "rejected" as const, code: "id_conflict", message: "conflict" })), "s1");
    const recs = await store.all();
    expect(recs[0].failure_code).toBe("id_conflict");
    expect(retargetable(recs, "s2", new Set([input.segment_id]))).toHaveLength(0);
    expect(await retarget(store, recs, "s2")).toBe(0);
  });

  it("uploads in bounded batches", async () => {
    const store = new MemoryQueueStore();
    const sizes: number[] = [];
    for (let i = 0; i < BATCH + 7; i++) await store.put(createObservation(input, "FW-TEST", "s1", new Date(Date.UTC(2026, 11, 20, 5, 0, i))));
    await syncPending(store, async (_s, p) => { sizes.push(p.length); return p.map((x) => ({ id: x.id, status: "created" as const })); }, "s1");
    expect(sizes).toEqual([BATCH, 7]);
  });
});

describe("timing helpers", () => {
  it("backs off exponentially with a cap", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 10].map(backoffMs)).toEqual([2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  });
  it("classifies freshness by configurable thresholds", () => {
    const now = new Date("2026-12-20T06:00:00Z");
    expect(ageMin("2026-12-20T05:00:00Z", now)).toBe(60);
    expect(ageMin("2026-12-20T07:00:00Z", now)).toBe(0);
    expect(freshnessOf(60, 120, 360)).toBe("fresh");
    expect(freshnessOf(200, 120, 360)).toBe("aging");
    expect(freshnessOf(400, 120, 360)).toBe("stale");
    expect(freshnessOf(400, 30, 500)).toBe("aging");
  });
});

describe("hazards", () => {
  it("are stored once each, in a fixed order, and sent with the report", () => {
    const r = createObservation({ ...input, hazards: ["ice", "drift", "ice"] }, "FW-TEST", "s1");
    expect(r.hazards).toEqual(["drift", "ice"]);
    expect(toPayload(r).hazards).toEqual(["drift", "ice"]);
  });

  it("are left out entirely when none are marked, so the payload is unchanged from before the field existed", () => {
    for (const r of [createObservation(input, "FW-TEST", "s1"), createObservation({ ...input, hazards: [] }, "FW-TEST", "s1")]) {
      expect("hazards" in r).toBe(false);
      expect("hazards" in toPayload(r)).toBe(false);
    }
  });
});

describe("deleting a report saved by mistake", () => {
  it("deletes a report that was never sent", async () => {
    const store = new MemoryQueueStore();
    const keep = createObservation(input, "FW-TEST", "s1");
    const wrong = createObservation({ ...input, segment_id: "KUP-013" }, "FW-TEST", "s1");
    await store.put(keep);
    await store.put(wrong);
    expect(discardable(wrong)).toBe(true);
    expect(await discardUnsent(store, wrong.id)).toBe(true);
    expect((await store.all()).map((r) => r.id)).toEqual([keep.id]);
    expect(await discardUnsent(store, wrong.id)).toBe(false); // already gone
  });

  it("refuses once a send was attempted, received or refused: the server may hold it", async () => {
    const store = new MemoryQueueStore();
    const server = fakeServer();
    const tried = createObservation(input, "FW-TEST", "s1");
    await store.put(tried);
    server.setDown(true);
    await syncPending(store, server.send, "s1"); // attempted; the answer never came
    const [afterTry] = await store.all();
    expect(afterTry.sync_state).toBe("pending");
    expect(discardable(afterTry)).toBe(false);
    expect(await discardUnsent(store, tried.id)).toBe(false);

    server.setDown(false);
    const refused = createObservation({ ...input, segment_id: "KUP-999" }, "FW-TEST", "s1");
    await store.put(refused);
    await syncPending(store, server.send, "s1");
    const all = await store.all();
    expect(all.map((r) => r.sync_state).sort()).toEqual(["failed", "synced"]);
    for (const r of all) expect(await discardUnsent(store, r.id)).toBe(false);
    expect(await store.all()).toHaveLength(2);
  });
});

describe("reports listed on the phone", () => {
  it("keeps an old refused or waiting report visible behind newer sent ones", () => {
    const at = (min: number) => new Date(Date.UTC(2026, 11, 20, 5, min));
    const old = { ...createObservation(input, "FW-TEST", "s1", at(0)), sync_state: "failed" as const, last_error: "unknown segment" };
    const waiting = createObservation(input, "FW-TEST", "s1", at(1));
    const sent = Array.from({ length: 12 }, (_, i) => ({ ...createObservation(input, "FW-TEST", "s1", at(2 + i)), sync_state: "synced" as const }));
    const shown = visibleReports([old, waiting, ...sent], 10);
    expect(shown.slice(0, 10).map((r) => r.id)).toEqual(sent.slice(-10).reverse().map((r) => r.id)); // newest first
    expect(shown.map((r) => r.id)).toContain(old.id);
    expect(shown.map((r) => r.id)).toContain(waiting.id);
    expect(shown).toHaveLength(12); // the two oldest sent ones are left out
  });
});
