#!/usr/bin/env node
// Generates synthetic sessions for the sample project by having Claude role-play travellers using
// the demo trip planner.
//   pnpm --filter traffic-sim start --sessions 15 --max-tokens 400000 [--model m] [--seed n] [--dry-run]
//     [--concurrency 1-8]
// Backfill (sessions spread over past weeks; prints a cost estimate and runs only with --yes):
//   pnpm --filter traffic-sim start --sessions 1800 --backfill-weeks 12 --max-tokens 15000000
//     [--estimate-from <tokens per session>] [--concurrency 4] [--yes] [--deadline-minutes 330]
// Any run: [--max-consecutive-failures 5] stops after that many sessions in a row fail at the Claude API.
// Env: ANTHROPIC_API_KEY, SIM_TRIBUTARY_KEY (secret key of prj_sample), TRIBUTARY_ENDPOINT, SIM_MODEL,
//      SIM_FAKE_CLAUDE=1 (scripted Claude stand-in; no API key needed).
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { BRAND } from "@tributary/schema";
import type { ClaudeLike } from "./agent.js";
import { createBackfillPlanner, utcMonday } from "./backfill.js";
import {
  DEFAULT_ESTIMATE_TOKENS_PER_SESSION,
  DEFAULT_MAX_TOKENS,
  DEFAULT_SESSIONS,
  ESTIMATE_INPUT_SHARE,
  estimateCost,
  estimateRunCost,
  resolveModel,
  type Env,
} from "./config.js";
import { createFakeClaude } from "./fake-claude.js";
import { createRng, newRun, planSession, type Rng, type SessionPlan } from "./personas.js";
import { CLIENT_NAMES, runSession, type SessionResult } from "./run-session.js";

export type SimulationOptions = {
  sessions: number;
  maxTokens: number;
  seed: number;
  model: string;
  endpoint: string;
  key: string;
  claude: ClaudeLike;
  fetch?: typeof globalThis.fetch;
  dryRun: boolean;
  log: (line: string) => void;
  /** Sessions run at once (default 1). `maxTokens` is shared by all of them. */
  concurrency?: number;
  /** Spread session starts over the past `weeks` weeks (ending at `now`, default the current time). */
  backfill?: { weeks: number; now?: Date };
  /** Stop the run after this many sessions in a row (across workers) fail at the Claude API. Default 5. */
  maxConsecutiveFailures?: number;
  /** Take no new session once this many ms have passed since the run started; running ones finish. */
  deadlineMs?: number;
  /** Waits between sessions after an API failure (injectable for tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Clock for the deadline (injectable for tests). */
  now?: () => number;
};

export const DEFAULT_MAX_CONSECUTIVE_FAILURES = 5;
/** Back-off before a worker's next session after a rate-limited / API-error session: doubles, capped. */
export const BACKOFF_START_MS = 15_000;
export const BACKOFF_MAX_MS = 5 * 60_000;
/** Session stops that mean the Claude API itself failed (after the SDK's own retries). */
const API_FAILURES: ReadonlySet<SessionResult["stop"]> = new Set(["rate_limited", "api_error"]);

export const MAX_CONCURRENCY = 8;

export type SimulationSummary = {
  sessionsRun: number;
  completed: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  events: number;
  cost: number | null;
  stoppedByBudget: boolean;
  /** Stopped after `maxConsecutiveFailures` sessions in a row failed at the Claude API. */
  stoppedByFailures: boolean;
  /** Stopped taking sessions at `deadlineMs`. */
  stoppedByDeadline: boolean;
  /** Flagged tool calls, and how many sessions had at least one of each kind. */
  flags: { unknownTool: number; fabricatedId: number; sessionsWithUnknownTool: number; sessionsWithFabricatedId: number };
  results: SessionResult[];
  /** Backfill only: sessions run per UTC Monday-week of their planned start, oldest first. */
  sessionsPerWeek?: Array<[monday: string, sessions: number]>;
};

const fmt = (n: number) => n.toLocaleString("en-US");

export async function runSimulation(o: SimulationOptions): Promise<SimulationSummary> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const startedMs = now();
  const maxFailures = o.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES;
  const rng = createRng(o.seed);
  // Each session gets its own seeded stream, so plans stay deterministic under concurrency.
  const sessionRng = () => createRng(Math.floor(rng() * 2 ** 32));
  type Planned = { i: number; plan: SessionPlan; at: Date | null; rng: Rng };
  let take: () => Planned | null;
  if (o.backfill) {
    // Plan in start order (returning users and the per-day pool depend on it), then run in a
    // seeded random order: a run cut short (token cap, job timeout) thins every week evenly
    // instead of losing the newest weeks.
    const planner = createBackfillPlanner(rng, o.sessions, o.backfill.weeks, o.backfill.now ?? new Date());
    const planned: Planned[] = Array.from({ length: o.sessions }, (_, i) => ({ i, ...planner(), rng: sessionRng() }));
    for (let k = planned.length - 1; k > 0; k--) {
      const j = Math.floor(rng() * (k + 1));
      [planned[k], planned[j]] = [planned[j]!, planned[k]!];
    }
    let next = 0;
    take = () => planned[next++] ?? null;
  } else {
    const run = newRun();
    let next = 0;
    take = () => (next < o.sessions ? { i: next++, plan: planSession(rng, run), at: null, rng: sessionRng() } : null);
  }
  const s: SimulationSummary = {
    sessionsRun: 0,
    completed: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    events: 0,
    cost: null,
    stoppedByBudget: false,
    stoppedByFailures: false,
    stoppedByDeadline: false,
    flags: { unknownTool: 0, fabricatedId: 0, sessionsWithUnknownTool: 0, sessionsWithFabricatedId: 0 },
    results: [],
  };

  // Tokens used so far by every session, updated after each Claude response, so concurrent
  // sessions share one --max-tokens budget.
  let used = 0;
  const claude: ClaudeLike = {
    messages: {
      async create(params) {
        const m = await o.claude.messages.create(params);
        used += m.usage.input_tokens + m.usage.output_tokens;
        return m;
      },
    },
  };
  const budgetExhausted = () => used >= o.maxTokens;
  // API failures in a row across all workers; any other session outcome resets it.
  let consecutiveFailures = 0;
  const pastDeadline = () => {
    if (o.deadlineMs !== undefined && now() - startedMs >= o.deadlineMs) s.stoppedByDeadline = true;
    return s.stoppedByDeadline;
  };
  const stopped = () => budgetExhausted() || s.stoppedByFailures || pastDeadline();

  // One handler for every session: the trackers share one event queue, which reports delivery
  // errors to whichever session created it, possibly after that session has ended.
  const ingestErrors = new Map<string, number>();
  const onIngestError = (m: string) => ingestErrors.set(m, (ingestErrors.get(m) ?? 0) + 1);

  const results: SessionResult[] = [];
  const starts: Date[] = [];
  const worker = async () => {
    let backoffMs = 0;
    while (!stopped()) {
      const planned = take();
      if (!planned) return;
      const { i, plan, at } = planned;
      const r = await runSession({
        plan,
        model: o.model,
        endpoint: o.endpoint,
        key: o.key,
        claude,
        rng: planned.rng,
        fetch: o.fetch,
        budgetExhausted,
        // Shift events from "now" back to the planned start; never into the future.
        ...(at ? { clockOffsetMs: Math.min(0, at.getTime() - Date.now()) } : {}),
        dryRun: o.dryRun,
        onIngestError,
        log: o.log,
      });
      results[i] = r;
      if (at) starts[i] = at;
      s.sessionsRun++;
      if (r.ok) s.completed++;
      s.toolCalls += r.toolCalls;
      s.inputTokens += r.inputTokens;
      s.outputTokens += r.outputTokens;
      s.events += r.events;
      s.flags.unknownTool += r.flags.unknownTool;
      s.flags.fabricatedId += r.flags.fabricatedId;
      if (r.flags.unknownTool > 0) s.flags.sessionsWithUnknownTool++;
      if (r.flags.fabricatedId > 0) s.flags.sessionsWithFabricatedId++;
      const who = plan.userId ? `${plan.returning ? "returning" : "new"} ${plan.userId}` : "anonymous";
      o.log(
        `#${i + 1}${at ? ` @${at.toISOString()}` : ""} ${plan.persona.name} | ${plan.goal.label} | ${CLIENT_NAMES[plan.client]} | ${who} | ` +
          `tools=${r.toolCalls}${r.flags.unknownTool ? ` unknown_tool=${r.flags.unknownTool}` : ""}${r.flags.fabricatedId ? ` made_up_id=${r.flags.fabricatedId}` : ""} tokens=${fmt(r.tokens)} ui=[${r.uiActions.join(",")}]${r.signedUp ? " signed_up" : ""} | ` +
          `${o.dryRun ? "would send" : "sent"} ${r.events} events | ${r.ok ? "ok" : "FAILED"} (${r.stop}${r.error ? `: ${r.error}` : ""})`,
      );
      if (!API_FAILURES.has(r.stop)) {
        consecutiveFailures = 0;
        backoffMs = 0;
        continue;
      }
      consecutiveFailures++;
      if (consecutiveFailures >= maxFailures && !s.stoppedByFailures) {
        s.stoppedByFailures = true;
        o.log(
          `Stopping: ${consecutiveFailures} sessions in a row failed at the Claude API (last: ${r.stop}${r.error ? `: ${r.error}` : ""}). ` +
            `Check the API key's rate limits, then re-run.`,
        );
      }
      if (stopped()) return;
      // Back off before this worker's next session, so a rate-limited period doesn't burn the plan.
      backoffMs = backoffMs ? Math.min(backoffMs * 2, BACKOFF_MAX_MS) : BACKOFF_START_MS;
      o.log(`  backing off ${Math.round(backoffMs / 1000)} s after ${r.stop}`);
      await sleep(backoffMs);
    }
  };
  const workers = Math.max(1, Math.min(o.concurrency ?? 1, MAX_CONCURRENCY));
  await Promise.all(Array.from({ length: workers }, worker));
  if (ingestErrors.size) {
    o.log(`Ingest errors | ${[...ingestErrors].map(([m, n]) => (n > 1 ? `${m} (×${n})` : m)).join("; ")}`);
  }

  s.results = results.filter(Boolean);
  if (o.backfill) {
    const perWeek = new Map<string, number>();
    for (const at of starts) if (at) perWeek.set(utcMonday(at), (perWeek.get(utcMonday(at)) ?? 0) + 1);
    s.sessionsPerWeek = [...perWeek].sort(([a], [b]) => a.localeCompare(b));
  }
  s.stoppedByBudget = s.inputTokens + s.outputTokens >= o.maxTokens;
  s.cost = estimateCost(o.model, s.inputTokens, s.outputTokens);
  return s;
}

/** The real Claude client, from the env object `main` validated (not process.env). */
export function createClaudeClient(env: Env): ClaudeLike {
  return new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 60_000, maxRetries: 2 }) as unknown as ClaudeLike;
}

export type MainDeps = {
  fetch?: typeof globalThis.fetch;
  /** Overrides the Claude client (tests). */
  claude?: ClaudeLike;
  /** Builds the real Claude client from the validated env; defaults to `createClaudeClient`. */
  createClaude?: (env: Env) => ClaudeLike;
  log?: (line: string) => void;
  /** Back-off sleep and clock (tests). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

/** Returns the process exit code. */
export async function main(argv: string[], env: Env, deps: MainDeps = {}): Promise<number> {
  const log = deps.log ?? ((l: string) => console.log(l));
  let values;
  try {
    ({ values } = parseArgs({
      args: argv.filter((a) => a !== "--"),
      options: {
        sessions: { type: "string" },
        "max-tokens": { type: "string", default: String(DEFAULT_MAX_TOKENS) },
        model: { type: "string" },
        seed: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        concurrency: { type: "string", default: "1" },
        "backfill-weeks": { type: "string" },
        "estimate-from": { type: "string" },
        yes: { type: "boolean", default: false },
        "deadline-minutes": { type: "string" },
        "max-consecutive-failures": { type: "string", default: String(DEFAULT_MAX_CONSECUTIVE_FAILURES) },
      },
    }));
  } catch (err) {
    log(err instanceof Error ? err.message : String(err));
    return 1;
  }
  const sessions = Number(values.sessions ?? DEFAULT_SESSIONS);
  const maxTokens = Number(values["max-tokens"]);
  const seed = values.seed !== undefined ? Number(values.seed) : Date.now() % 2 ** 32;
  const numeric: Array<[string, number]> = [
    ["--sessions", sessions],
    ["--max-tokens", maxTokens],
    ["--seed", seed],
  ];
  for (const [flag, v] of numeric) {
    if (!Number.isInteger(v) || v < 0) {
      log(`${flag} must be a non-negative integer`);
      return 1;
    }
  }
  const concurrency = Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY) {
    log(`--concurrency must be an integer from 1 to ${MAX_CONCURRENCY}`);
    return 1;
  }
  const positive: Array<[string, string | undefined]> = [
    ["--backfill-weeks", values["backfill-weeks"]],
    ["--estimate-from", values["estimate-from"]],
    ["--deadline-minutes", values["deadline-minutes"]],
    ["--max-consecutive-failures", values["max-consecutive-failures"]],
  ];
  for (const [flag, v] of positive) {
    if (v !== undefined && !(Number.isInteger(Number(v)) && Number(v) > 0)) {
      log(`${flag} must be a positive integer`);
      return 1;
    }
  }
  const backfillWeeks = values["backfill-weeks"] !== undefined ? Number(values["backfill-weeks"]) : null;
  const deadlineMinutes = values["deadline-minutes"] !== undefined ? Number(values["deadline-minutes"]) : null;
  const maxConsecutiveFailures = Number(values["max-consecutive-failures"]);
  if (backfillWeeks !== null && values.sessions === undefined) {
    log("--backfill-weeks needs an explicit --sessions (the total number of sessions to spread over the weeks)");
    return 1;
  }
  const dryRun = values["dry-run"];
  const fake = dryRun || env.SIM_FAKE_CLAUDE === "1";
  const model = resolveModel(values.model, env);

  if (backfillWeeks !== null) {
    // The cost gate: print the estimate before anything runs; only --yes goes on.
    const fromFlag = values["estimate-from"] !== undefined;
    const perSession = fromFlag ? Number(values["estimate-from"]) : DEFAULT_ESTIMATE_TOKENS_PER_SESSION;
    const est = estimateRunCost(model, sessions, perSession);
    const money =
      est.cost === null || est.maxCost === null
        ? "cost unknown (no price entry)"
        : `about $${est.cost.toFixed(2)} (at ${Math.round(ESTIMATE_INPUT_SHARE * 100)}% input tokens; at most $${est.maxCost.toFixed(2)} if all were output)`;
    log(
      `Estimate | backfill of ${fmt(sessions)} sessions over ${backfillWeeks} weeks | ${fmt(perSession)} tokens/session ` +
        `(${fromFlag ? "--estimate-from" : "default"}) = ${fmt(est.tokens)} tokens on ${model} | ${money}`,
    );
    if (est.tokens > maxTokens) {
      log(
        `Refusing to start: the estimate of ${fmt(est.tokens)} tokens exceeds --max-tokens ${fmt(maxTokens)}, which would stop the run ` +
          `after about ${fmt(Math.floor(maxTokens / perSession))} sessions. Raise --max-tokens or lower --sessions.`,
      );
      return 1;
    }
    if (!values.yes) {
      log("Nothing was run. Re-run with --yes to start the backfill.");
      return 0;
    }
  }

  let endpoint = env.TRIBUTARY_ENDPOINT ?? "";
  let key = env.SIM_TRIBUTARY_KEY ?? "";
  if (dryRun) {
    endpoint ||= "http://dry-run.invalid";
    key ||= `${BRAND.keyPrefix}dry_run`;
  } else {
    const missing = [
      ...(!fake && !env.ANTHROPIC_API_KEY && !deps.claude ? ["ANTHROPIC_API_KEY"] : []),
      ...(!key ? ["SIM_TRIBUTARY_KEY"] : []),
      ...(!endpoint ? ["TRIBUTARY_ENDPOINT"] : []),
    ];
    if (missing.length) {
      log(`Missing environment variables: ${missing.join(", ")}.`);
      log(`  ANTHROPIC_API_KEY   Claude API key (or SIM_FAKE_CLAUDE=1 for a scripted stand-in)`);
      log(`  SIM_TRIBUTARY_KEY   secret project key (${BRAND.keyPrefix}...) of the sample project prj_sample`);
      log(`  TRIBUTARY_ENDPOINT  base URL of the Tributary deployment, e.g. http://localhost:3000`);
      log(`Or run with --dry-run to see what would happen without any network calls.`);
      return 1;
    }
    if (!key.startsWith(BRAND.keyPrefix)) {
      log(`SIM_TRIBUTARY_KEY must be a secret project key starting with ${BRAND.keyPrefix}`);
      return 1;
    }
  }

  const claude = deps.claude ?? (fake ? createFakeClaude() : (deps.createClaude ?? createClaudeClient)(env));
  const mode = dryRun ? "DRY RUN (scripted Claude, no events sent) | " : fake ? "SIM_FAKE_CLAUDE (scripted Claude) | " : "";
  const now = deps.now ?? Date.now;
  const started = new Date(now());
  // For a backfill this is also the end of the session window (T in the runbook).
  log(`Start | ${started.toISOString()} (UTC)`);
  log(
    `${mode}model=${model} sessions=${sessions} max-tokens=${fmt(maxTokens)} seed=${seed} concurrency=${concurrency}` +
      `${backfillWeeks !== null ? ` backfill-weeks=${backfillWeeks}` : ""}` +
      `${deadlineMinutes !== null ? ` deadline-minutes=${deadlineMinutes}` : ""} endpoint=${endpoint}`,
  );
  const s = await runSimulation({
    sessions,
    maxTokens,
    seed,
    model,
    endpoint,
    key,
    claude,
    fetch: deps.fetch,
    dryRun,
    log,
    concurrency,
    maxConsecutiveFailures,
    now,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...(deadlineMinutes !== null ? { deadlineMs: deadlineMinutes * 60_000 } : {}),
    ...(backfillWeeks !== null ? { backfill: { weeks: backfillWeeks, now: started } } : {}),
  });
  const cost = s.cost === null ? "unknown (no price entry)" : `$${s.cost.toFixed(4)}`;
  log(
    `Total | sessions: ${s.sessionsRun} (${s.completed} completed) | tool calls: ${s.toolCalls} | ` +
      `tokens: ${fmt(s.inputTokens + s.outputTokens)} (in ${fmt(s.inputTokens)}, out ${fmt(s.outputTokens)}) | ` +
      `estimated cost: ${cost}${fake ? " (scripted, not billed)" : ""} | ` +
      `events ${dryRun ? "that would be sent" : "sent"}: ${s.events}${s.stoppedByBudget ? " | stopped at --max-tokens" : ""}` +
      `${s.stoppedByFailures ? ` | stopped after ${maxConsecutiveFailures} consecutive failed sessions` : ""}` +
      `${s.stoppedByDeadline ? ` | stopped at --deadline-minutes ${deadlineMinutes}` : ""}`,
  );
  const share = (n: number) => (s.sessionsRun ? Math.round((100 * n) / s.sessionsRun) : 0);
  log(
    `Flags | unknown tool: ${s.flags.unknownTool} calls in ${s.flags.sessionsWithUnknownTool} sessions (${share(s.flags.sessionsWithUnknownTool)}%) | ` +
      `made-up ID: ${s.flags.fabricatedId} calls in ${s.flags.sessionsWithFabricatedId} sessions (${share(s.flags.sessionsWithFabricatedId)}%)`,
  );
  if (s.sessionsPerWeek) {
    log(`Backfill | ${backfillWeeks} weeks | sessions per week (UTC Monday): ${s.sessionsPerWeek.map(([w, n]) => `${w}: ${n}`).join(", ")}`);
  }
  return dryRun || s.completed >= 1 ? 0 : 1;
}

function isEntryPoint(): boolean {
  try {
    return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
