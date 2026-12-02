import type { TributaryCtx } from "@tributary/schema";
import { CORRELATION_META_KEY as META_KEY } from "@tributary/schema/constants";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** Accepts a whole tool result (`{ _meta }`) or a bare `_meta` object; returns a valid ctx or null. */
export function extractCtx(input: unknown): TributaryCtx | null {
  if (!isObj(input)) return null;
  let raw = input[META_KEY];
  if (raw === undefined && isObj(input._meta)) raw = input._meta[META_KEY];
  if (!isObj(raw)) return null;
  const { v, sid, anon, uid, client } = raw;
  if (
    v !== 1 ||
    typeof sid !== "string" ||
    typeof anon !== "string" ||
    !anon ||
    anon.length > 128 ||
    !(uid === null || typeof uid === "string") ||
    (client !== "chatgpt" && client !== "claude" && client !== "other")
  )
    return null;
  return { v, sid, anon, uid, client };
}
