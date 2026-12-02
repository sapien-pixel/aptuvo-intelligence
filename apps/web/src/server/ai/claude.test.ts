import type Anthropic from "@anthropic-ai/sdk";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { getDb } from "../db/client";
import { aiUsage, projects } from "../db/schema";
import { DAILY_TOKEN_BUDGET } from "../intents/constants";
import { AiError, callTool, getClaude, type ClaudeLike } from "./claude";
import { createFakeIntentClaude, SESSION_MARKER } from "./fake-claude";
import { recordUsage, todayUtc } from "./usage";

async function makeProject() {
  const [p] = await getDb().insert(projects).values({ name: "claude-test" }).returning();
  return p.id;
}

function scripted(inputs: unknown[], usage = { input_tokens: 10, output_tokens: 5 }) {
  const create = vi.fn(async (p: Anthropic.MessageCreateParamsNonStreaming) => {
    void p;
    const input = inputs.shift();
    return {
      id: "m",
      type: "message",
      role: "assistant",
      model: "x",
      stop_reason: "tool_use",
      stop_sequence: null,
      content: [{ type: "tool_use", id: "t", name: "pick", input }],
      usage,
    } as unknown as Anthropic.Message;
  });
  const claude: ClaudeLike = { messages: { create } };
  return { claude, create };
}

const tool = { name: "pick", description: "d", input_schema: { type: "object" } };
const schema = z.object({ n: z.number() });
const params = { system: "s", user: "u", tool, schema, maxTokens: 100 };

describe("getClaude", () => {
  it("returns null when INTENTS_ENABLED is 'false'", () => {
    expect(getClaude({ ANTHROPIC_API_KEY: "k", INTENTS_ENABLED: "false" })).toBeNull();
  });
  it("returns null without ANTHROPIC_API_KEY", () => {
    expect(getClaude({})).toBeNull();
  });
  it("returns a client when enabled with a key", () => {
    expect(getClaude({ ANTHROPIC_API_KEY: "k", INTENTS_ENABLED: "true" })).not.toBeNull();
  });
  it("gives the real client a 20 s timeout and at most one retry", () => {
    const client = getClaude({ ANTHROPIC_API_KEY: "k" }) as unknown as { timeout: number; maxRetries: number };
    expect(client).toMatchObject({ timeout: 20_000, maxRetries: 1 });
  });
  it("returns the fake only when AI_FAKE=1 outside production", () => {
    const fake = getClaude({ AI_FAKE: "1", NODE_ENV: "development" });
    expect(fake).not.toBeNull();
    expect(fake).toHaveProperty("calls");
    expect(getClaude({ AI_FAKE: "1", NODE_ENV: "production" })).toBeNull();
    expect(getClaude({ AI_FAKE: "1", NODE_ENV: "development", INTENTS_ENABLED: "false" })).toBeNull();
  });
});

describe("callTool", () => {
  it("forces tool_choice to the named tool and parses its input", async () => {
    const pid = await makeProject();
    const { claude, create } = scripted([{ n: 7 }]);
    const out = await callTool({ claude, projectId: pid }, params);
    expect(out).toEqual({ n: 7 });
    const sent = create.mock.calls[0]![0];
    expect(sent.tool_choice).toEqual({ type: "tool", name: "pick" });
    expect(sent.tools?.[0]).toMatchObject({ name: "pick" });
    expect(sent.max_tokens).toBe(100);
  });

  it("retries once on a schema-invalid tool input, then throws AiError('invalid')", async () => {
    const pid = await makeProject();
    const ok = scripted([{ n: "x" }, { n: 2 }]);
    expect(await callTool({ claude: ok.claude, projectId: pid }, params)).toEqual({ n: 2 });
    expect(ok.create).toHaveBeenCalledTimes(2);

    const bad = scripted([{ n: "x" }, { n: "y" }, { n: 3 }]);
    await expect(callTool({ claude: bad.claude, projectId: pid }, params)).rejects.toMatchObject({
      name: "AiError",
      kind: "invalid",
    });
    expect(bad.create).toHaveBeenCalledTimes(2);
  });

  it("records input+output tokens for the project and UTC day", async () => {
    const pid = await makeProject();
    const { claude } = scripted([{ n: 1 }], { input_tokens: 123, output_tokens: 45 });
    await callTool({ claude, projectId: pid }, params);
    const [row] = await getDb().select().from(aiUsage).where(eq(aiUsage.projectId, pid));
    expect(row).toMatchObject({ day: todayUtc(), inputTokens: 123, outputTokens: 45 });
  });

  it("throws AiError('budget') without calling Claude once the daily budget is spent", async () => {
    const pid = await makeProject();
    await recordUsage(pid, DAILY_TOKEN_BUDGET, 0);
    const { claude, create } = scripted([{ n: 1 }]);
    await expect(callTool({ claude, projectId: pid }, params)).rejects.toMatchObject({ kind: "budget" });
    expect(create).not.toHaveBeenCalled();
    expect(await callTool({ claude, projectId: pid }, params, { ignoreBudget: true })).toEqual({ n: 1 });
  });

  it("wraps SDK failures as AiError('api')", async () => {
    const pid = await makeProject();
    const claude: ClaudeLike = { messages: { create: async () => { throw new Error("boom"); } } };
    const err = await callTool({ claude, projectId: pid }, params).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err.kind).toBe("api");
  });
});

type Out = { intents: unknown[]; headline: string; cards: unknown[]; labels: { session_id: string; intent_id?: string; new_intent?: unknown }[] };

describe("fake intent claude", () => {
  const call = async (name: string, user: string) => {
    const c = createFakeIntentClaude();
    const r = await c.messages.create({
      model: "m",
      max_tokens: 1,
      messages: [{ role: "user", content: user }],
      tools: [{ name, description: "", input_schema: { type: "object" } }],
      tool_choice: { type: "tool", name },
    });
    const b = r.content[0] as { input: Out };
    return b.input;
  };

  it("seed_intents yields 8-20 intents", async () => {
    const out = await call("seed_intents", "x");
    expect(out.intents.length).toBeGreaterThanOrEqual(8);
    expect(out.intents.length).toBeLessThanOrEqual(20);
  });

  it("assign_intents labels every session, reusing a listed intent when present", async () => {
    const sessions = `<sessions>\n${SESSION_MARKER}s1\nhi\n${SESSION_MARKER}s2\nyo\n</sessions>`;
    const none = await call("assign_intents", sessions);
    expect(none.labels.map((l) => l.session_id)).toEqual(["s1", "s2"]);
    expect(none.labels[0].new_intent).toBeDefined();
    const withIntents = await call(
      "assign_intents",
      `<intents>\n- int_a: Plan trip — Plans trips\n</intents>\n${sessions}`,
    );
    expect(withIntents.labels[0]).toMatchObject({ intent_id: "int_a" });
  });

  it("write_briefing returns a headline and cards", async () => {
    const out = await call("write_briefing", '{"sessions": 5}');
    expect(out.headline).toBeTruthy();
    expect(out.cards.length).toBeGreaterThan(0);
  });
});
