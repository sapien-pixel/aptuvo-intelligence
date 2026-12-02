import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CORRELATION_META_KEY, EventSchema } from "@tributary/schema";
import { attach, init, trackAction } from "./index.js";
import { _reset, buildWidgetEvent, createSender } from "./internal.js";
import { SDK_VERSION } from "./version.js";

const ctx = { v: 1, sid: "sid1", anon: "anon1", uid: "u1", client: "chatgpt" };
const tick = () => new Promise((r) => setTimeout(r, 0));

let fetchMock: ReturnType<typeof vi.fn>;
const events = (): any[] =>
  fetchMock.mock.calls.flatMap((c) => JSON.parse((c[1] as any).body).events);

beforeEach(() => {
  _reset();
  fetchMock = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
  delete (window as any).openai;
  init({ publishableKey: "trib_pub_x", endpoint: "https://api.test", widgetId: "w1" });
});
afterEach(() => vi.unstubAllGlobals());

describe("widget", () => {
  it("does nothing (no fetch, no throw) without an attached context", async () => {
    expect(() => trackAction("click")).not.toThrow();
    await tick();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("attach emits one widget_view; re-attaching the same ctx does not emit again", async () => {
    attach({ _meta: { [CORRELATION_META_KEY]: ctx } });
    attach({ [CORRELATION_META_KEY]: { ...ctx } });
    await tick();
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ type: "widget_view", widget_id: "w1", action: null });
    const [url, opts] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.test/v1/events");
    expect(opts.keepalive).toBe(true);
    expect(opts.headers.Authorization).toBe("Bearer trib_pub_x");
  });

  it("trackAction sends widget_action with ctx ids and properties", async () => {
    attach({ _meta: { [CORRELATION_META_KEY]: ctx } });
    trackAction("buy", { n: 2 });
    await tick();
    const ev = events();
    expect(ev).toHaveLength(2); // batched in one request
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ev[1]).toMatchObject({
      type: "widget_action",
      action: "buy",
      properties: { n: 2 },
      transport_session_id: "sid1",
      anonymous_id: "anon1",
      user_id: "u1",
      client: "chatgpt",
      client_name: "",
      is_synthetic: false,
      sdk_version: SDK_VERSION,
    });
  });

  it("auto-attaches from window.openai.toolResponseMetadata and on openai:set_globals", async () => {
    _reset();
    (window as any).openai = { toolResponseMetadata: { [CORRELATION_META_KEY]: ctx } };
    init({ publishableKey: "k", endpoint: "https://api.test", widgetId: "w1" });
    await tick();
    expect(events()).toHaveLength(1);
    const ctx2 = { ...ctx, sid: "sid2" };
    window.dispatchEvent(
      new CustomEvent("openai:set_globals", {
        detail: { globals: { toolResponseMetadata: { [CORRELATION_META_KEY]: ctx2 } } },
      }),
    );
    await tick();
    expect(events().map((e) => e.transport_session_id)).toEqual(["sid1", "sid2"]);
  });

  it("two different ctx objects keep separate widget_view events with their own sid", async () => {
    attach({ _meta: { [CORRELATION_META_KEY]: ctx } });
    attach({ _meta: { [CORRELATION_META_KEY]: { ...ctx, sid: "sid2" } } });
    trackAction("x");
    await tick();
    const ev = events();
    expect(ev.filter((e) => e.type === "widget_view").map((e) => e.transport_session_id)).toEqual([
      "sid1",
      "sid2",
    ]);
    expect(ev[2].transport_session_id).toBe("sid2");
  });

  it("swallows fetch rejections and malformed toolResult values", async () => {
    fetchMock.mockRejectedValue(new Error("net"));
    for (const bad of [null, undefined, 3, "x", [], {}, { _meta: null }, { _meta: { [CORRELATION_META_KEY]: { v: 2 } } }]) {
      expect(() => attach(bad)).not.toThrow();
    }
    attach({ _meta: { [CORRELATION_META_KEY]: ctx } });
    expect(() => trackAction("a", undefined)).not.toThrow();
    await tick();
    expect(fetchMock).toHaveBeenCalled();
    vi.stubGlobal("fetch", undefined);
    expect(() => trackAction("b")).not.toThrow();
    await tick();
  });

  it("every emitted event validates against EventSchema", async () => {
    attach({ _meta: { [CORRELATION_META_KEY]: { ...ctx, uid: null, sid: "" } } });
    trackAction("a", { x: 1 });
    await tick();
    expect(events().length).toBe(2);
    for (const e of events()) expect(EventSchema.parse(e)).toBeTruthy();
    expect(events()[0].transport_session_id).toBeNull();
  });

  it("SDK_VERSION equals package.json version", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect(SDK_VERSION).toBe(pkg.version);
  });
});

describe("attach before init", () => {
  const initOpts = { publishableKey: "k", endpoint: "https://api.test", widgetId: "w7" };
  beforeEach(() => _reset());

  it("attach then init emits exactly one widget_view with the init widget_id", async () => {
    attach({ _meta: { [CORRELATION_META_KEY]: ctx } });
    await tick();
    expect(fetchMock).not.toHaveBeenCalled();
    init(initOpts);
    await tick();
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ type: "widget_view", widget_id: "w7" });
  });

  it("attach, init, attach same ctx still emits one view", async () => {
    attach({ _meta: { [CORRELATION_META_KEY]: ctx } });
    init(initOpts);
    attach({ _meta: { [CORRELATION_META_KEY]: ctx } });
    await tick();
    expect(events()).toHaveLength(1);
  });

  it("ChatGPT auto-attach after an earlier manual attach of the same ctx emits one view", async () => {
    attach({ _meta: { [CORRELATION_META_KEY]: ctx } });
    (window as any).openai = { toolResponseMetadata: { [CORRELATION_META_KEY]: ctx } };
    init(initOpts);
    await tick();
    expect(events()).toHaveLength(1);
  });
});

describe("iife bundle", () => {
  it("does not contain zod", () => {
    const text = readFileSync("dist/widget.iife.js", "utf8");
    expect(text).not.toMatch(/zod/i);
  });
});

describe("internal sender", () => {
  it("builds synthetic events and flushes", async () => {
    const ev = buildWidgetEvent(ctx as any, "widget_action", "w9", "go", { a: 1 }, true);
    expect(EventSchema.parse(ev).is_synthetic).toBe(true);
    const f = vi.fn(async () => new Response("{}"));
    const s = createSender({ key: "k", endpoint: "https://e", fetch: f as any });
    s.send([ev]);
    await s.flush();
    expect(f).toHaveBeenCalledTimes(1);
    expect(JSON.parse((f.mock.calls[0] as any)[1].body)).toMatchObject({ schema_version: 1 });
  });
});
