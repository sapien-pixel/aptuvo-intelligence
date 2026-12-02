import { describe, expect, it } from "vitest";
import { TributaryCtxSchema } from "@tributary/schema";
import { attachCorrelation, buildCorrelation, CORRELATION_META_KEY, type TributaryCtx } from "./index.js";

const ctx = { sid: "a".repeat(32), anon: `anon_${"a".repeat(32)}`, uid: "user_1", client: "claude" as const };

describe("correlation", () => {
  it("buildCorrelation returns a v1 TributaryCtx that the schema accepts", () => {
    const c: TributaryCtx = buildCorrelation(ctx);
    expect(c).toEqual({ v: 1, ...ctx });
    expect(TributaryCtxSchema.parse(c)).toEqual(c);
    expect(CORRELATION_META_KEY).toBe("tributary/ctx");
  });

  it("buildCorrelation accepts a null uid and an empty sid", () => {
    const c = buildCorrelation({ sid: "", anon: "x", uid: null, client: "other" });
    expect(TributaryCtxSchema.parse(c)).toEqual({ v: 1, sid: "", anon: "x", uid: null, client: "other" });
  });

  it("schema rejects other versions and unknown client kinds", () => {
    expect(TributaryCtxSchema.safeParse({ ...buildCorrelation(ctx), v: 2 }).success).toBe(false);
    expect(TributaryCtxSchema.safeParse({ ...buildCorrelation(ctx), client: "gemini" }).success).toBe(false);
  });

  it("attachCorrelation copies the result and merges with existing _meta", () => {
    const result = { content: [{ type: "text", text: "hi" }], _meta: { other: 1 } };
    const out = attachCorrelation(result, buildCorrelation(ctx));
    expect(out).not.toBe(result);
    expect(out).toEqual({ content: result.content, _meta: { other: 1, "tributary/ctx": { v: 1, ...ctx } } });
    expect(result._meta).toEqual({ other: 1 }); // original untouched
  });

  it("attachCorrelation replaces a non-object _meta", () => {
    const out = attachCorrelation({ content: [], _meta: "junk" }, buildCorrelation(ctx));
    expect(out._meta).toEqual({ "tributary/ctx": { v: 1, ...ctx } });
  });
});
