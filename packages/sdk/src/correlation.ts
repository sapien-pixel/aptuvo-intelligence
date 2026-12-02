import { CORRELATION_META_KEY, type ClientKind, type TributaryCtx } from "@tributary/schema";

export { CORRELATION_META_KEY, type TributaryCtx };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

export function buildCorrelation(ctx: {
  sid: string;
  anon: string;
  uid: string | null;
  client: ClientKind;
}): TributaryCtx {
  return { v: 1, sid: ctx.sid, anon: ctx.anon, uid: ctx.uid, client: ctx.client };
}

/** Returns a copy of a tool result with the correlation block merged into its `_meta`. */
export function attachCorrelation<T extends Obj>(result: T, ctx: TributaryCtx): T & { _meta: Obj } {
  const meta = isObj(result._meta) ? result._meta : {};
  return { ...result, _meta: { ...meta, [CORRELATION_META_KEY]: ctx } };
}
