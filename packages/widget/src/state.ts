import type { TributaryCtx } from "@tributary/schema";
import type { createSender } from "./send.js";

export const state = {
  sender: null as ReturnType<typeof createSender> | null,
  widgetId: "",
  current: null as TributaryCtx | null,
  seen: new Set<string>(),
  pending: new Map<string, TributaryCtx>(),
};
