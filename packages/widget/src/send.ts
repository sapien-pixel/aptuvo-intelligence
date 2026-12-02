import type { TributaryCtx, TributaryEvent } from "@tributary/schema";
import { SDK_VERSION } from "./version.js";

function uuid(): string {
  try {
    const c = (globalThis as { crypto?: Crypto }).crypto;
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
  } catch {
    /* fall through */
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === "x" ? r : (r & 3) | 8).toString(16);
  });
}

export function buildWidgetEvent(
  ctx: TributaryCtx,
  kind: "widget_view" | "widget_action",
  widgetId: string,
  action?: string | null,
  properties?: Record<string, unknown>,
  synthetic?: boolean,
): TributaryEvent {
  return {
    type: kind,
    event_id: uuid(),
    timestamp: new Date().toISOString(),
    transport_session_id: ctx.sid || null,
    user_id: ctx.uid,
    anonymous_id: ctx.anon,
    client: ctx.client,
    client_name: "",
    client_version: "",
    sdk_version: SDK_VERSION,
    is_synthetic: !!synthetic,
    widget_id: widgetId,
    action: kind === "widget_view" ? null : (action ?? null),
    properties: properties ?? {},
  };
}

export interface SenderOptions {
  key: string;
  endpoint: string;
  synthetic?: boolean;
  fetch?: typeof fetch;
}

export function createSender(opts: SenderOptions): {
  send(events: TributaryEvent[]): void;
  flush(): Promise<void>;
} {
  let queue: TributaryEvent[] = [];
  let scheduled = false;
  let inflight: Promise<void>[] = [];

  const drain = (): void => {
    scheduled = false;
    const events = queue;
    queue = [];
    if (!events.length) return;
    try {
      const f = opts.fetch ?? globalThis.fetch;
      const body = JSON.stringify({
        schema_version: 1,
        events: opts.synthetic ? events.map((e) => ({ ...e, is_synthetic: true })) : events,
      });
      const p = Promise.resolve(
        f(opts.endpoint.replace(/\/+$/, "") + "/v1/events", {
          method: "POST",
          keepalive: true,
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + opts.key },
          body,
        }),
      ).then(
        () => undefined,
        () => undefined,
      );
      inflight.push(p);
    } catch {
      /* swallow */
    }
  };

  return {
    send(events) {
      try {
        queue.push(...events);
        if (!scheduled) {
          scheduled = true;
          queueMicrotask(drain);
        }
      } catch {
        /* swallow */
      }
    },
    async flush() {
      try {
        drain();
        const p = inflight;
        inflight = [];
        await Promise.all(p);
      } catch {
        /* swallow */
      }
    },
  };
}
