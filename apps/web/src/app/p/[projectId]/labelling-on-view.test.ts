import { describe, expect, it } from "vitest";
import { shouldLabelOnView } from "./labelling-on-view";

describe("shouldLabelOnView", () => {
  it("labels on view only for writers with pending sessions", () => {
    expect(shouldLabelOnView({ canWrite: true, pending: 3 })).toBe(true);
    expect(shouldLabelOnView({ canWrite: true, pending: 0 })).toBe(false);
    expect(shouldLabelOnView({ canWrite: false, pending: 3 })).toBe(false);
    expect(shouldLabelOnView({ canWrite: false, pending: 0 })).toBe(false);
  });
});
