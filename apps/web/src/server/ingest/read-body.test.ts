import { describe, expect, it } from "vitest";
import { readBodyCapped } from "./read-body";

function chunked(chunks: number, size: number) {
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (pulled >= chunks) return c.close();
      pulled++;
      c.enqueue(new Uint8Array(size).fill(97));
    },
  });
  return { stream, pulled: () => pulled };
}
const mk = (stream: ReadableStream<Uint8Array>) =>
  new Request("http://x/", { method: "POST", body: stream, duplex: "half" } as RequestInit);

describe("readBodyCapped", () => {
  it("reads a small body", async () => {
    const r = await readBodyCapped(new Request("http://x/", { method: "POST", body: "hello" }));
    expect(r).toEqual({ ok: true, text: "hello" });
  });

  it("accepts a body of exactly the cap", async () => {
    const r = await readBodyCapped(new Request("http://x/", { method: "POST", body: "a".repeat(10) }), 10);
    expect(r.ok).toBe(true);
  });

  it("returns 413 and stops reading a chunked body over the cap", async () => {
    const { stream, pulled } = chunked(80, 65_536); // 5 MB
    const r = await readBodyCapped(mk(stream));
    expect(r).toEqual({ ok: false, status: 413 });
    expect(pulled() * 65_536).toBeLessThan(2 * 1_048_576);
  });

  it("treats a request with no body as empty text", async () => {
    const r = await readBodyCapped(new Request("http://x/", { method: "POST" }));
    expect(r).toEqual({ ok: true, text: "" });
  });
});
