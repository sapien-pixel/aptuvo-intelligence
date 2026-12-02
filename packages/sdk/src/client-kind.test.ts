import { describe, expect, it } from "vitest";
import { toClientKind } from "./client-kind.js";

describe("toClientKind", () => {
  it.each([
    ["openai-mcp", "chatgpt"],
    ["ChatGPT", "chatgpt"],
    ["claude-ai", "claude"],
    ["Claude Code", "claude"],
    ["cursor", "other"],
    [undefined, "other"],
  ] as const)("maps %s to %s", (name, kind) => {
    expect(toClientKind(name)).toBe(kind);
  });
});
