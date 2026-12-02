import { describe, expect, it } from "vitest";
import { isPublicHttpsUrl, publicOrigin } from "./public-origin";

describe("publicOrigin", () => {
  it("returns the origin of a public https URL", () => {
    expect(publicOrigin("https://app.example.com/x")?.origin).toBe("https://app.example.com");
  });
  it("returns null for localhost, loopback, http and junk", () => {
    for (const u of ["http://localhost:3000", "https://localhost", "https://foo.localhost", "https://127.0.0.1", "https://0.0.0.0", "https://[::1]", "http://app.example.com", "nope", ""]) {
      expect(publicOrigin(u)).toBeNull();
      expect(isPublicHttpsUrl(u)).toBe(false);
    }
  });
});
