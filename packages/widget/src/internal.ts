import { resetHosts } from "./hosts.js";
import { state } from "./state.js";

export { createSender, buildWidgetEvent } from "./send.js";
export type { SenderOptions } from "./send.js";

/** Test helper: clears all widget module state. */
export function _reset(): void {
  state.sender = null;
  state.widgetId = "";
  state.current = null;
  state.seen = new Set();
  state.pending = new Map();
  resetHosts();
}
