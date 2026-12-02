import { describe, expect, it } from "vitest";
import { BRAND } from "@tributary/schema";
import { KEY_ENV, installSnippet, publicEndpoint } from "./snippet";

describe("installSnippet", () => {
  const s = installSnippet({ endpoint: "https://app.example.com", installCommand: true });

  it("starts with the install command", () => {
    expect(s.split("\n")[0]).toBe("pnpm add @tributary/sdk");
  });

  it("without the install command is the same code and nothing else", () => {
    const code = installSnippet({ endpoint: "https://app.example.com", installCommand: false });
    expect(code).not.toContain("pnpm");
    expect(`pnpm add @tributary/sdk\n\n${code}`).toBe(s);
  });

  it("uses the given endpoint", () => {
    expect(s).toContain('endpoint: "https://app.example.com"');
    expect(s).toContain("injectIntentParam: true");
  });

  it("reads the key from an env variable named after the brand", () => {
    expect(KEY_ENV).toBe(`${BRAND.name.toUpperCase()}_KEY`);
    expect(s).toContain(`projectKey: process.env.${KEY_ENV}!`);
  });

  it("calls track before connect, with the explaining comment directly above", () => {
    const lines = s.split("\n");
    const t = lines.findIndex((l) => l.startsWith("const tracker = track(server"));
    const c = lines.findIndex((l) => l.startsWith("await server.connect(transport)"));
    expect(t).toBeGreaterThan(0);
    expect(c).toBeGreaterThan(t);
    expect(lines[t - 1]).toBe(
      "// Call track() before server.connect(): it wraps the transport you connect.",
    );
  });
});

describe("publicEndpoint", () => {
  it.each(["https://app.example.com", "https://localhost.example.com"])("keeps %s", (url) => {
    expect(publicEndpoint(url)).toBe(url);
  });
  it.each(["http://localhost:3000", "https://localhost", "https://app.localhost", "https://127.0.0.1", "https://[::1]:3000", "http://app.example.com"])(
    "replaces %s",
    (url) => expect(publicEndpoint(url)).toBe(`https://your-${BRAND.name.toLowerCase()}-endpoint`),
  );
});
