import { afterEach, describe, expect, it, vi } from "vitest";
import { createSeenIds, isIdArgName, isUnknownToolResponse } from "./flags.js";

afterEach(() => vi.useRealTimers());

const textResult = (text: string) => ({ content: [{ type: "text", text }] });

describe("isIdArgName", () => {
  it("isIdArgName: id, trip_id, tripId, trip_ids → true; idea, video, width → false", () => {
    for (const n of ["id", "ID", "Id", "trip_id", "trip_ID", "tripId", "tripID", "trip_ids", "tripIds", "tripIDs", "ids"]) {
      expect(isIdArgName(n), n).toBe(true);
    }
    for (const n of ["idea", "video", "width", "valid", "paid", "android", "identity", "ideas", ""]) {
      expect(isIdArgName(n), n).toBe(false);
    }
  });
});

describe("createSeenIds", () => {
  it("check returns null when the id value appeared in an earlier structuredContent", () => {
    const seen = createSeenIds();
    seen.rememberResult("s1", { content: [], structuredContent: { trips: [{ id: "T-1001", name: "Lisbon" }] } });
    expect(seen.check("s1", { trip_id: "T-1001" })).toBeNull();
  });

  it("check returns null when the id appeared inside JSON text content", () => {
    const seen = createSeenIds();
    seen.rememberResult("s1", textResult(JSON.stringify({ trips: [{ id: "T-2002" }, { id: "T-2003" }] })));
    expect(seen.check("s1", { tripId: "T-2003" })).toBeNull();
    expect(seen.check("s1", { trip_ids: ["T-2002", "T-2003"] })).toBeNull();
  });

  it("finds ids in plain (non-JSON) text, split into tokens", () => {
    const seen = createSeenIds();
    seen.rememberResult("s1", textResult("Found 2 trips: T-3001 (Lisbon), T-3002 (Porto)."));
    expect(seen.check("s1", { id: "T-3001" })).toBeNull();
    expect(seen.check("s1", { id: "T-3002" })).toBeNull();
    expect(seen.check("s1", { id: "T-3003" })).toBe("id");
  });

  it("check returns 'trip_id' for a value never seen in this session", () => {
    const seen = createSeenIds();
    seen.rememberResult("s1", textResult(JSON.stringify({ trips: [{ id: "T-1001" }] })));
    expect(seen.check("s1", { trip_id: "T-4471" })).toBe("trip_id");
    expect(seen.check("s1", { trip_ids: ["T-1001", "T-4471"] })).toBe("trip_ids");
    expect(seen.check("fresh", { trip_id: "T-4471" })).toBe("trip_id");
  });

  it("checks id args in name order and ignores non-id args and non-string values", () => {
    const seen = createSeenIds();
    seen.rememberArgs("s1", { user_id: "U-1" });
    expect(seen.check("s1", { user_id: "U-1", destination: "nowhere", trip_id: "T-9", account_id: "A-9" })).toBe(
      "account_id",
    );
    expect(seen.check("s1", { trip_id: 4471, count: "7", video: "v-1" })).toBeNull();
  });

  it("skips id-like arg names longer than 128 chars (fabricated_arg is capped at 128)", () => {
    const seen = createSeenIds();
    const long = `${"x".repeat(126)}_id`; // 129 chars
    const max = `${"y".repeat(125)}_id`; // 128 chars
    expect(seen.check("s1", { [long]: "T-1" })).toBeNull();
    expect(seen.check("s1", { [long]: "T-1", [max]: "T-2" })).toBe(max);
  });

  it("remembered args count as seen", () => {
    const seen = createSeenIds();
    seen.rememberArgs("s1", { email: "a@b.co", trip_id: "T-77" });
    expect(seen.check("s1", { trip_id: "T-77" })).toBeNull();
  });

  it("values seen in session A don't count for session B", () => {
    const seen = createSeenIds();
    seen.rememberResult("A", textResult(JSON.stringify({ id: "T-5" })));
    expect(seen.check("A", { id: "T-5" })).toBeNull();
    expect(seen.check("B", { id: "T-5" })).toBe("id");
  });

  it("keeps at most 500 values per session and evicts sessions after the TTL", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-27T00:00:00Z"));
    const seen = createSeenIds();
    const ids = Array.from({ length: 600 }, (_, i) => `ID-${i}`);
    seen.rememberResult("s1", { structuredContent: { ids } });
    expect(seen.check("s1", { id: "ID-0" })).toBe("id"); // oldest evicted
    expect(seen.check("s1", { id: "ID-99" })).toBe("id");
    expect(seen.check("s1", { id: "ID-100" })).toBeNull();
    expect(seen.check("s1", { id: "ID-599" })).toBeNull();

    vi.setSystemTime(Date.now() + 29 * 60_000);
    expect(seen.check("s1", { id: "ID-599" })).toBeNull(); // access refreshes the TTL
    vi.setSystemTime(Date.now() + 30 * 60_000 + 1);
    expect(seen.check("s1", { id: "ID-599" })).toBe("id");
  });

  it("keeps at most maxSessions sessions, evicting the least recently used", () => {
    const seen = createSeenIds({ maxSessions: 2 });
    seen.rememberArgs("a", { id: "x" });
    seen.rememberArgs("b", { id: "x" });
    seen.check("a", { id: "x" }); // a is now most recent
    seen.rememberArgs("c", { id: "x" });
    expect(seen.check("a", { id: "x" })).toBeNull();
    expect(seen.check("c", { id: "x" })).toBeNull();
    expect(seen.check("b", { id: "x" })).toBe("id");
  });

  it("a 5 MB result, depth-50 nesting, or non-JSON text never throws and finishes under 50 ms", () => {
    const seen = createSeenIds();
    const big = "x".repeat(5 * 1024 * 1024);
    let deep: unknown = "T-deep";
    for (let i = 0; i < 50; i++) deep = { child: deep };
    const wide: Record<string, string> = {};
    for (let i = 0; i < 50_000; i++) wide[`k${i}`] = `v${i}`;
    const inputs: unknown[] = [
      textResult(big),
      textResult(`{"a": "${"y".repeat(5 * 1024 * 1024)}`),
      textResult(Array.from({ length: 300_000 }, (_, i) => `tok${i}`).join(" ")),
      { structuredContent: { blob: big } },
      { structuredContent: deep },
      { structuredContent: wide },
      textResult("not json at all {{{"),
      null,
      "str",
      { content: "nope", structuredContent: 5 },
    ];
    // CPU time, not wall time: under a parallel `pnpm test` the process can be preempted for
    // tens of ms mid-scan, which is scheduler noise, not the scan's cost (~8 ms worst alone).
    const cpuMs = (since: NodeJS.CpuUsage) => {
      const d = process.cpuUsage(since);
      return (d.user + d.system) / 1000;
    };
    for (const r of inputs) {
      const t0 = process.cpuUsage();
      expect(() => seen.rememberResult("s1", r)).not.toThrow();
      expect(() => seen.check("s1", { id: "T-1" })).not.toThrow();
      expect(cpuMs(t0)).toBeLessThan(50);
    }
    expect(() => seen.rememberArgs("s1", deep)).not.toThrow();
    expect(seen.check("s1", { id: "T-deep" })).toBe("id"); // deeper than 8 levels: not scanned
  });
});

describe("isUnknownToolResponse", () => {
  it("matches the v1 isError result and the v2 JSON-RPC error for a missing tool", () => {
    const v1 = {
      jsonrpc: "2.0" as const,
      id: 1,
      result: { content: [{ type: "text", text: "MCP error -32602: Tool book_flight not found" }], isError: true },
    };
    const v2 = { jsonrpc: "2.0" as const, id: 1, error: { code: -32602, message: "Tool book_flight not found" } };
    expect(isUnknownToolResponse(v1, "book_flight")).toBe(true);
    expect(isUnknownToolResponse(v2, "book_flight")).toBe(true);
    expect(isUnknownToolResponse({ jsonrpc: "2.0", id: 1, error: { code: 1, message: "Unknown tool: book_flight" } }, "book_flight")).toBe(true);
  });

  it("does not match normal errors, other tools' names, or successful results", () => {
    const err = (message: string) => ({ jsonrpc: "2.0" as const, id: 1, error: { code: -32602, message } });
    expect(isUnknownToolResponse(err("Tool book_flight not found"), "search_trips")).toBe(false);
    expect(isUnknownToolResponse(err("Trip T-1 not found"), "get_trip_details")).toBe(false);
    expect(isUnknownToolResponse(err("Tool book_flight not found"), "")).toBe(false);
    expect(
      isUnknownToolResponse(
        { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Tool book_flight not found" }] } },
        "book_flight",
      ),
    ).toBe(false);
    expect(
      isUnknownToolResponse(
        { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "no such place" }], isError: true } },
        "search_trips",
      ),
    ).toBe(false);
  });
});
