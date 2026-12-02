import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TributaryEvent } from "@tributary/schema";
import { EventQueue } from "./queue.js";

let n = 0;
const ev = (extra: Record<string, unknown> = {}): TributaryEvent =>
  ({
    event_id: `id-${n++}`,
    type: "session_start",
    timestamp: "2026-01-01T00:00:00.000Z",
    transport_session_id: null,
    user_id: null,
    anonymous_id: "a",
    client: "other",
    client_name: "x",
    client_version: "1",
    sdk_version: "0.1.0",
    is_synthetic: false,
    ...extra,
  }) as TributaryEvent;

const ok = () => new Response(JSON.stringify({ accepted: 1, rejected: 0 }), { status: 200 });
const status = (s: number) => () => Promise.resolve(new Response("{}", { status: s }));

function make(fetchImpl: (...a: unknown[]) => unknown, opts: Record<string, unknown> = {}) {
  const fetchFn = vi.fn(fetchImpl);
  const onError = vi.fn();
  const q = new EventQueue({
    endpoint: "https://t.example",
    projectKey: "trib_pk_k",
    fetch: fetchFn as unknown as typeof fetch,
    onError,
    ...opts,
  });
  return { q, fetchFn, onError };
}
const bodyOf = (fetchFn: ReturnType<typeof vi.fn>, i = 0) =>
  JSON.parse((fetchFn.mock.calls[i]![1] as { body: string }).body);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("EventQueue", () => {
  it("flushes when flushAt events are queued", async () => {
    const { q, fetchFn } = make(async () => ok());
    for (let i = 0; i < 20; i++) q.enqueue(ev());
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://t.example/v1/events");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      Authorization: "Bearer trib_pk_k",
      "Content-Type": "application/json",
    });
    const body = bodyOf(fetchFn);
    expect(body.schema_version).toBe(1);
    expect(body.events).toHaveLength(20);
    await q.shutdown();
  });

  it("flushes on the interval", async () => {
    const { q, fetchFn } = make(async () => ok());
    q.enqueue(ev());
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchFn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await q.shutdown();
  });

  it("retries 503 up to 3 times then reports via onError", async () => {
    const { q, fetchFn, onError } = make(status(503));
    q.enqueue(ev());
    const p = q.flush();
    await vi.advanceTimersByTimeAsync(500 + 1000 + 2000);
    await p;
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(onError).toHaveBeenCalledTimes(1);
    await q.shutdown();
  });

  it("retries 429 and network errors, then succeeds", async () => {
    let calls = 0;
    const { q, fetchFn, onError } = make(async () => {
      calls++;
      if (calls === 1) return new Response("{}", { status: 429 });
      if (calls === 2) throw new TypeError("network");
      return ok();
    });
    q.enqueue(ev());
    const p = q.flush();
    await vi.advanceTimersByTimeAsync(500 + 1000);
    await p;
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(onError).not.toHaveBeenCalled();
    await q.shutdown();
  });

  it("does not retry 400", async () => {
    const { q, fetchFn, onError } = make(status(400));
    q.enqueue(ev());
    await q.flush();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    await q.shutdown();
  });

  it("drops oldest beyond 1000 and counts drops", async () => {
    const { q, fetchFn } = make(() => new Promise(() => {}));
    for (let i = 0; i < 1005; i++) q.enqueue(ev());
    expect(q.droppedCount).toBe(5);
    expect(fetchFn.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("enqueue never throws even if fetch throws synchronously", async () => {
    const { q, onError } = make(() => {
      throw new Error("boom");
    });
    expect(() => {
      for (let i = 0; i < 20; i++) q.enqueue(ev());
    }).not.toThrow();
    const p = q.flush();
    await vi.advanceTimersByTimeAsync(3500);
    await p;
    expect(onError).toHaveBeenCalled();
  });

  it("splits batches over 500 events", async () => {
    const { q, fetchFn } = make(async () => ok(), { maxQueue: 2000, flushAt: 10_000 });
    for (let i = 0; i < 1200; i++) q.enqueue(ev());
    await q.flush();
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(bodyOf(fetchFn, 0).events).toHaveLength(500);
    expect(bodyOf(fetchFn, 2).events).toHaveLength(200);
  });

  it("halves batches over 1 MB and drops a single oversized event", async () => {
    const { q, fetchFn, onError } = make(async () => ok(), { flushAt: 10_000 });
    const big = "x".repeat(600_000);
    q.enqueue(ev({ client_name: big }));
    q.enqueue(ev({ client_name: big }));
    q.enqueue(ev({ client_name: "y".repeat(1_100_000) }));
    await q.flush();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchFn, 0).events).toHaveLength(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("allows only one flush in flight; later events wait for the next flush", async () => {
    let release!: () => void;
    let calls = 0;
    const { q, fetchFn } = make(() => {
      calls++;
      if (calls === 1) return new Promise((r) => (release = () => r(ok())));
      return Promise.resolve(ok());
    });
    q.enqueue(ev());
    const p1 = q.flush();
    await vi.advanceTimersByTimeAsync(0);
    q.enqueue(ev());
    const p2 = q.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([p1, p2]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchFn, 1).events).toHaveLength(1);
  });

  it("shutdown flushes, clears the timer and reports later events via onError", async () => {
    const { q, fetchFn, onError } = make(async () => ok());
    q.enqueue(ev());
    await q.shutdown();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    q.enqueue(ev());
    q.enqueue(ev());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/shut down/) }));
  });

  it("aborts a hanging request, retries, and recovers afterwards", async () => {
    let calls = 0;
    const signals: AbortSignal[] = [];
    const { q, fetchFn, onError } = make((_u, init) => {
      calls++;
      signals.push((init as RequestInit).signal as AbortSignal);
      if (calls <= 4) return new Promise(() => {});
      return Promise.resolve(ok());
    });
    q.enqueue(ev());
    const p = q.flush();
    await vi.advanceTimersByTimeAsync(10_000 * 4 + 500 + 1000 + 2000);
    await p;
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(signals[0]!.aborted).toBe(true);
    expect(onError).toHaveBeenCalledTimes(1);
    q.enqueue(ev());
    await q.flush();
    expect(fetchFn).toHaveBeenCalledTimes(5);
    await q.shutdown();
  });

  it("shutdown resolves within shutdownTimeoutMs when fetch hangs forever", async () => {
    const { q } = make(() => new Promise(() => {}), { shutdownTimeoutMs: 5000 });
    q.enqueue(ev());
    let done = false;
    const p = q.shutdown().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(4999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
  });

  it("makes no further fetch attempts once shutdown has timed out on a hanging fetch", async () => {
    const { q, fetchFn, onError } = make(() => new Promise(() => {}), { shutdownTimeoutMs: 5000 });
    q.enqueue(ev());
    const p = q.shutdown();
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // Without abandoning, retries would continue for ~10s * 4 + 0.5s + 1s + 2s.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("unrefs every timer it creates so it never keeps the process alive", async () => {
    vi.useRealTimers();
    const realSetTimeout = globalThis.setTimeout;
    const handles: NodeJS.Timeout[] = [];
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      const t = realSetTimeout(fn, ms);
      handles.push(t);
      return t;
    }) as typeof setTimeout);
    try {
      let calls = 0;
      const { q } = make(
        () => {
          calls++;
          return new Promise(() => {}); // hangs: request timeout, retry sleep, shutdown limit
        },
        { requestTimeoutMs: 10, maxRetries: 1, shutdownTimeoutMs: 1000 },
      );
      q.enqueue(ev());
      const p = q.shutdown();
      await new Promise((r) => realSetTimeout(r, 50)); // request timed out; retry sleep pending
      expect(calls).toBe(1);
      // shutdown limit timer, request timeout timer, retry sleep timer
      expect(handles.length).toBeGreaterThanOrEqual(3);
      for (const h of handles) expect(h.hasRef()).toBe(false);
      void p;
    } finally {
      spy.mockRestore();
    }
  });

  it("reports 200 responses with rejected events via onError, once per response", async () => {
    const { q, onError } = make(
      async () =>
        new Response(
          JSON.stringify({ accepted: 1, rejected: [{ index: 0, reason: "x" }, { index: 1, reason: "y" }] }),
          { status: 200 },
        ),
    );
    q.enqueue(ev());
    q.enqueue(ev());
    q.enqueue(ev());
    await q.flush();
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0]![0] as Error).message).toBe("tributary: 2 events rejected: x");
  });

  it("passes rejected entries to onRejected instead of onError", async () => {
    const onRejected = vi.fn();
    const { q, onError } = make(
      async () => new Response(JSON.stringify({ accepted: 0, rejected: [{ index: 0, reason: "bad" }] }), { status: 200 }),
      { onRejected },
    );
    q.enqueue(ev());
    await q.flush();
    expect(onRejected).toHaveBeenCalledWith([{ index: 0, reason: "bad" }]);
    expect(onError).not.toHaveBeenCalled();
  });
});
