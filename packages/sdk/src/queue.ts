import { SCHEMA_VERSION, type TributaryEvent } from "@tributary/schema";

export type QueueOptions = {
  endpoint: string;
  projectKey: string;
  fetch?: typeof fetch;
  flushAt?: number;
  flushIntervalMs?: number;
  maxQueue?: number;
  maxRetries?: number;
  requestTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  onError?: (err: unknown) => void;
  /** Called when the server accepts a batch but rejects some events. Default: one onError per response. */
  onRejected?: (rejected: { index: number; reason: string }[]) => void;
};

const MAX_BATCH = 500;
const MAX_BODY_BYTES = 1024 * 1024;

/** setTimeout that never keeps the host process alive. */
function unrefTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
  const t = setTimeout(fn, ms);
  (t as { unref?: () => void }).unref?.();
  return t;
}

const sleep = (ms: number) => new Promise<void>((r) => unrefTimeout(r, ms));

export class EventQueue {
  private buffer: TributaryEvent[] = [];
  private inFlight = 0;
  private chain: Promise<void> = Promise.resolve();
  private pendingFlushes = 0;
  private closed = false;
  /** Set once shutdown's time limit fires: in-flight work gives up instead of retrying. */
  private abandoned = false;
  private timer: ReturnType<typeof setInterval>;
  private dropped = 0;

  private readonly url: string;
  private readonly fetchFn: typeof fetch;
  private readonly flushAt: number;
  private readonly maxQueue: number;
  private readonly maxRetries: number;
  private readonly requestTimeoutMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly onError: (err: unknown) => void;

  constructor(private readonly opts: QueueOptions) {
    this.url = `${opts.endpoint.replace(/\/+$/, "")}/v1/events`;
    this.fetchFn = opts.fetch ?? ((...a) => globalThis.fetch(...a));
    this.flushAt = opts.flushAt ?? 20;
    this.maxQueue = opts.maxQueue ?? 1000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 10_000;
    this.shutdownTimeoutMs = opts.shutdownTimeoutMs ?? 5_000;
    this.onError = opts.onError ?? (() => {});
    this.timer = setInterval(() => {
      if (this.buffer.length > 0) void this.flush();
    }, opts.flushIntervalMs ?? 2000);
    (this.timer as { unref?: () => void }).unref?.();
  }

  get droppedCount(): number {
    return this.dropped;
  }

  enqueue(e: TributaryEvent): void {
    try {
      if (this.closed) {
        this.report(new Error("tributary: event dropped because the queue is shut down"));
        return;
      }
      this.buffer.push(e);
      // In-flight events count toward capacity so memory stays bounded while the network hangs.
      while (this.buffer.length + this.inFlight > this.maxQueue && this.buffer.length > 0) {
        this.buffer.shift();
        this.dropped++;
      }
      if (this.buffer.length >= this.flushAt && this.pendingFlushes === 0) void this.flush();
    } catch (err) {
      this.report(err);
    }
  }

  flush(): Promise<void> {
    this.pendingFlushes++;
    const run = this.chain.then(() => this.drain());
    this.chain = run.finally(() => {
      this.pendingFlushes--;
    });
    return run;
  }

  async shutdown(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      clearInterval(this.timer);
    }
    let t: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((r) => {
      t = unrefTimeout(() => {
        this.abandoned = true;
        r();
      }, this.shutdownTimeoutMs);
    });
    try {
      await Promise.race([this.flush().catch(() => {}), limit]);
    } finally {
      clearTimeout(t);
    }
  }

  private report(err: unknown): void {
    try {
      this.onError(err);
    } catch {
      // never throw into the host
    }
  }

  private async reportRejected(res: Response): Promise<void> {
    try {
      const data: unknown = await res.json();
      const raw = (data as { rejected?: unknown } | null)?.rejected;
      if (!Array.isArray(raw) || raw.length === 0) return;
      const rejected = raw.map((r: unknown) => {
        const o = (r ?? {}) as { index?: unknown; reason?: unknown };
        return {
          index: typeof o.index === "number" ? o.index : -1,
          reason: typeof o.reason === "string" ? o.reason : "unknown",
        };
      });
      if (this.opts.onRejected) this.opts.onRejected(rejected);
      else
        this.report(new Error(`tributary: ${rejected.length} events rejected: ${rejected[0]!.reason}`));
    } catch {
      // unreadable body or throwing callback: the batch itself was accepted
    }
  }

  private async drain(): Promise<void> {
    try {
      const events = this.buffer.splice(0);
      this.inFlight = events.length;
      for (let i = 0; i < events.length; i += MAX_BATCH) {
        await this.sendBatch(events.slice(i, i + MAX_BATCH));
      }
    } catch (err) {
      this.report(err);
    } finally {
      this.inFlight = 0;
    }
  }

  private async sendBatch(events: TributaryEvent[]): Promise<void> {
    let body: string;
    try {
      body = JSON.stringify({ schema_version: SCHEMA_VERSION, events });
    } catch (err) {
      this.report(err);
      return;
    }
    if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) {
      if (events.length === 1) {
        this.report(new Error("tributary: event exceeds 1 MB and was dropped"));
        return;
      }
      const mid = Math.ceil(events.length / 2);
      await this.sendBatch(events.slice(0, mid));
      await this.sendBatch(events.slice(mid));
      return;
    }
    await this.post(body);
  }

  private async post(body: string): Promise<void> {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) await sleep(500 * 2 ** (attempt - 1));
      if (this.abandoned) {
        this.report(lastErr ?? new Error("tributary: shutdown timed out; batch abandoned"));
        return;
      }
      const ctrl = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = unrefTimeout(() => {
            ctrl.abort();
            reject(new Error(`tributary: request timed out after ${this.requestTimeoutMs}ms`));
          }, this.requestTimeoutMs);
        });
        const res = await Promise.race([
          this.fetchFn(this.url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${this.opts.projectKey}`,
              "Content-Type": "application/json",
            },
            body,
            signal: ctrl.signal,
          }),
          timeout,
        ]);
        if (res.ok) {
          await this.reportRejected(res);
          return;
        }
        lastErr = new Error(`tributary: ingest responded ${res.status}`);
        if (res.status !== 429 && res.status < 500) break;
      } catch (err) {
        lastErr = err;
      } finally {
        clearTimeout(timer);
      }
    }
    this.report(lastErr);
  }
}
