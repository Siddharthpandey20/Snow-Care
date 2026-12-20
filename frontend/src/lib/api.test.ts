import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, TIMEOUT_MS } from "./api";

/** A fetch that never answers (a weak signal), but stops when the request is aborted, as browsers do. */
function hangingFetch() {
  return vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("request time limits", () => {
  it("gives up on a read that never answers and says so (not 'offline')", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", hangingFetch());
    const p = api.fieldSession("abc", "key").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS.read - 1);
    let settled = false;
    void p.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    const err = (await p) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(0); // treated like no connection: the saved copy is shown and the queue retries
    expect(err.code).toBe("timeout");
  });

  it("allows writes longer, up to API Gateway's own limit", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", hangingFetch());
    const p = api.submitObservations("abc", []).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS.read + 1);
    let settled = false;
    void p.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS.write);
    expect(((await p) as ApiError).code).toBe("timeout");
    expect(TIMEOUT_MS.write).toBeLessThanOrEqual(30_000);
  });

  it("lets an analysis the operator asked for run past the read limit, up to API Gateway's", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", hangingFetch());
    const p = api.sensitivity("abc", "M-01").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS.read + 1);
    let settled = false;
    void p.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS.analysis);
    expect(((await p) as ApiError).code).toBe("timeout");
    expect(TIMEOUT_MS.analysis).toBeLessThan(30_000);
  });

  it("a refused connection is still a network error, reported at once", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    const err = (await api.health().catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe("network_error");
    expect(err.status).toBe(0);
  });

  it("an answer in time is returned normally and the timer is cleared", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ status: "ok" }), { status: 200 }))));
    await expect(api.health()).resolves.toMatchObject({ status: "ok" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
