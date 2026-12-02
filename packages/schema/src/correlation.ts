import { z } from "zod";
import { ClientKindSchema } from "./events.js";

import { CORRELATION_META_KEY } from "./constants.js";

export { CORRELATION_META_KEY };

/**
 * Correlation block attached to every `tools/call` result so a widget can tie its events to the
 * server-side session. `sid` is the hashed MCP session id ("" if none); the raw id never leaves
 * the server process.
 */
export const TributaryCtxSchema = z.object({
  v: z.literal(1),
  sid: z.string(),
  anon: z.string(),
  uid: z.string().nullable(),
  client: ClientKindSchema,
});
export type TributaryCtx = z.infer<typeof TributaryCtxSchema>;
