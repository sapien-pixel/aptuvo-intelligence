import type { TributaryCtx } from "@tributary/schema";
import { extractCtx } from "./context.js";
import { watchChatGPT } from "./hosts.js";
import { buildWidgetEvent, createSender } from "./send.js";
import { state } from "./state.js";

export function init(opts: { publishableKey: string; endpoint: string; widgetId: string }): void {
  try {
    state.sender = createSender({ key: opts.publishableKey, endpoint: opts.endpoint });
    state.widgetId = opts.widgetId;
    const queued = [...state.pending.values()];
    state.pending = new Map();
    for (const c of queued) emitView(c);
    watchChatGPT(attach);
  } catch {
    /* swallow */
  }
}

function emitView(ctx: TributaryCtx): void {
  const k = ctx.sid + "\u0000" + ctx.anon;
  if (!state.sender || state.seen.has(k)) return;
  state.seen.add(k);
  state.sender.send([buildWidgetEvent(ctx, "widget_view", state.widgetId)]);
}

export function attach(toolResult: unknown): void {
  try {
    const ctx = extractCtx(toolResult);
    if (!ctx) return;
    state.current = ctx;
    if (state.sender) emitView(ctx);
    else state.pending.set(ctx.sid + "\u0000" + ctx.anon, ctx);
  } catch {
    /* swallow */
  }
}

export function trackAction(action: string, properties?: Record<string, unknown>): void {
  try {
    if (!state.current || !state.sender) return;
    state.sender.send([buildWidgetEvent(state.current, "widget_action", state.widgetId, action, properties)]);
  } catch {
    /* swallow */
  }
}
