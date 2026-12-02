import { describe, expect, it } from "vitest";
import { toastFor } from "./toast-for";

describe("toastFor", () => {
  it("ok → success with the given text", () => {
    expect(toastFor({ ok: true }, "Intent renamed")).toEqual({ kind: "success", text: "Intent renamed" });
  });

  it("not ok → the action's own error, never the success text", () => {
    const t = toastFor({ ok: false, error: "Read-only sample project" }, "Intent renamed");
    expect(t).toEqual({ kind: "error", text: "Read-only sample project" });
  });
});
