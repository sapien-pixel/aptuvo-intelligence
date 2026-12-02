// Local-only UI fixture for screenshots: rebuilds `prj_ui_fixture` (21 days of realistic Trip
// Planner traffic, labelled, with a Briefing) and `prj_ui_empty`, both owned by ui@tributary.local.
//   pnpm --filter web seed-ui-fixture
// Refuses unless Postgres and ClickHouse are both local; there is no override. Claude is never
// called: labelling and the Briefing run through the existing code paths with a scripted fake.
import type { ClientKind } from "@tributary/schema";
import { asc, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { createFakeIntentClaude } from "../src/server/ai/fake-claude";
import { getClickHouse } from "../src/server/clickhouse";
import { getDb } from "../src/server/db/client";
import { apiKeys, member, organization, projects, user } from "../src/server/db/schema";
import { createFunnel, DEFAULT_FUNNEL, setDefaultFunnel } from "../src/server/funnels-store";
import { processBody } from "../src/server/ingest/handle-ingest";
import { getInsights, refreshInsights } from "../src/server/insights/store";
import { insightWindows } from "../src/server/insights/window";
import { runBacklog } from "../src/server/intents/backlog";
import { SESSION_MARKER } from "../src/server/intents/constants";
import { labelProject } from "../src/server/intents/label";
import { countPending } from "../src/server/intents/pending";
import { setKeyConversion } from "../src/server/key-conversion";
import { seedTargetCheck, uiFixtureTargetOk } from "../src/server/sample/seed-target";
import { run, SESSIONS_CTE } from "../src/server/sessions/queries";

const FIXTURE_ID = "prj_ui_fixture";
const FIXTURE_NAME = "Trip Planner (UI fixture)";
const EMPTY_ID = "prj_ui_empty";
const EMPTY_NAME = "Empty project (UI fixture)";
const UI_EMAIL = "ui@tributary.local";
const DAYS = 21;
const SEED = 20261128;

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

// ---------------------------------------------------------------------------------------------
// Guard: local hosts only, checked before anything touches a database.

const target = seedTargetCheck(process.env, []);
console.log(`Postgres host: ${target.postgresHost}`);
console.log(`ClickHouse host: ${target.clickhouseHost}`);
if (!uiFixtureTargetOk(process.env, process.argv.slice(2))) {
  console.error("Refusing: the UI fixture only seeds local databases (localhost, 127.0.0.1 or ::1, with no host override in the URL query), and has no override flag.");
  process.exit(1);
}

// ---------------------------------------------------------------------------------------------
// Deterministic randomness.

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;
const pick = <T,>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
const between = (rng: Rng, lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));
const hex = (rng: Rng, n: number) => Array.from({ length: n }, () => Math.floor(rng() * 16).toString(16)).join("");
const uuid = (rng: Rng) => {
  const h = hex(rng, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${"89ab"[Math.floor(rng() * 4)]}${h.slice(17, 20)}-${h.slice(20)}`;
};
function weighted<T>(rng: Rng, items: readonly { value: T; weight: number }[]): T {
  const total = items.reduce((s, i) => s + i.weight, 0);
  let r = rng() * total;
  for (const i of items) if ((r -= i.weight) < 0) return i.value;
  return items[items.length - 1]!.value;
}

// ---------------------------------------------------------------------------------------------
// The story the data tells: 8 intents; in the last 7 days weekend getaways grow ~35%, flight
// comparisons convert worse, and get_trip_details gets more made-up trip ids.

type IntentKey = "weekend" | "flights" | "venue" | "multicity" | "visa" | "budget" | "family" | "lastminute";

const INTENTS: Record<
  IntentKey,
  { label: string; description: string; weight: number; hints: string[]; goal: string; searches: [number, number]; details: number; save: number }
> = {
  weekend: {
    label: "Plan a weekend getaway",
    description: "Short leisure trips of two to four nights, usually for a couple or a small group.",
    weight: 20,
    hints: ["Plan a weekend getaway to {d} for {n}", "Long weekend in {d}, something relaxed for {n} of us", "Find me a quick escape to {d}"],
    goal: "Weekend getaway to {d}",
    searches: [1, 2],
    details: 0.72,
    save: 0.55,
  },
  flights: {
    label: "Compare flight prices",
    description: "Comparing fares and dates across destinations before committing to a trip.",
    weight: 17,
    hints: ["Compare flight prices to {d} and {d2}", "Which is cheaper to fly to, {d} or {d2}?", "Cheapest dates to fly to {d} for {n}"],
    goal: "Cheapest way to fly to {d}",
    searches: [2, 3],
    details: 0.66,
    save: 0.5,
  },
  venue: {
    label: "Find hotels near a venue",
    description: "Looking for a place to stay close to a conference, stadium or event venue.",
    weight: 12,
    hints: ["Hotels near the conference center in {d}", "Somewhere to stay near the stadium in {d}", "Hotel within walking distance of the venue in {d}"],
    goal: "Hotel near a venue in {d}",
    searches: [1, 2],
    details: 0.7,
    save: 0.45,
  },
  multicity: {
    label: "Build a multi-city itinerary",
    description: "Planning a longer route that strings several cities together.",
    weight: 11,
    hints: ["Two weeks across {d} and {d2}", "Plan a route through {d}, {d2} and {d3}", "Multi-city trip starting in {d}"],
    goal: "Multi-city route via {d} and {d2}",
    searches: [2, 3],
    details: 0.62,
    save: 0.42,
  },
  visa: {
    label: "Check visa rules",
    description: "Questions about entry requirements, visas and passports for a destination.",
    weight: 9,
    hints: ["Do I need a visa for {d}?", "Entry requirements for {d} on a US passport", "Visa rules for a ten-day trip to {d}"],
    goal: "Entry requirements for {d}",
    searches: [1, 1],
    details: 0.35,
    save: 0.2,
  },
  budget: {
    label: "Estimate a trip budget",
    description: "Working out what a trip would cost in total for a group.",
    weight: 13,
    hints: ["How much would a week in {d} cost for {n}?", "Budget for {n} people in {d}", "Is {d} affordable for {n} in spring?"],
    goal: "Total cost of a week in {d}",
    searches: [1, 2],
    details: 0.6,
    save: 0.32,
  },
  family: {
    label: "Find family-friendly trips",
    description: "Trips that work with children: activities, pace and accommodation for families.",
    weight: 10,
    hints: ["Kid-friendly trip to {d} for a family of {n}", "Family holiday in {d} with toddlers", "Things to do in {d} with kids"],
    goal: "Family trip to {d}",
    searches: [1, 2],
    details: 0.68,
    save: 0.48,
  },
  lastminute: {
    label: "Book a last-minute deal",
    description: "Spontaneous trips leaving within days, chasing the cheapest available option.",
    weight: 8,
    hints: ["Any last-minute deals to {d} this weekend?", "Leaving Friday, cheapest trip to {d}", "Spontaneous trip somewhere warm, maybe {d}"],
    goal: "Last-minute trip to {d}",
    searches: [1, 2],
    details: 0.74,
    save: 0.58,
  },
};
const INTENT_KEYS = Object.keys(INTENTS) as IntentKey[];
/** Intent weight multipliers in the last 7 days: weekend getaways grow, flight comparisons ease off. */
const RECENT_WEIGHT: Partial<Record<IntentKey, number>> = { weekend: 1.4, flights: 0.85 };

const DESTINATIONS = [
  { code: "lis", name: "Lisbon" },
  { code: "tok", name: "Tokyo" },
  { code: "mex", name: "Mexico City" },
  { code: "rey", name: "Reykjavik" },
  { code: "cpt", name: "Cape Town" },
  { code: "kyo", name: "Kyoto" },
  { code: "bcn", name: "Barcelona" },
  { code: "nyc", name: "New York" },
] as const;
const UNSUPPORTED = ["Paris", "Bali", "Rome", "Dubai"];
const UNKNOWN_TOOLS = ["book_flight", "get_weather", "cancel_booking", "check_visa"];

const CLIENTS: { value: { client: ClientKind; name: string }; weight: number }[] = [
  { value: { client: "chatgpt", name: "openai-mcp" }, weight: 50 },
  { value: { client: "claude", name: "claude-ai" }, weight: 38 },
  { value: { client: "other", name: "cursor-vscode" }, weight: 12 },
];

/** Each generated hint text and the intent and goal it stands for: the fake labeller's answer key. */
const answerKey = new Map<string, { intent: IntentKey; goal: string }>();

// ---------------------------------------------------------------------------------------------
// Event generation.

type Ev = Record<string, unknown>;
type Actor = { userId: string | null; anonymousId: string };

function fill(template: string, dests: string[], travelers: number): string {
  return template.replace("{d}", dests[0]!).replace("{d2}", dests[1]!).replace("{d3}", dests[2]!).replace("{n}", String(travelers));
}

function genSession(rng: Rng, startMs: number, intent: IntentKey, recent: boolean, actor: Actor, synthetic: boolean) {
  const spec = INTENTS[intent];
  const c = weighted(rng, CLIENTS);
  const transport = hex(rng, 32);
  const travelers = between(rng, 1, 5);
  const shuffled = [...DESTINATIONS].sort(() => rng() - 0.5);
  const dests = shuffled.slice(0, 3);
  const hint = fill(pick(rng, spec.hints), dests.map((d) => d.name), travelers);
  answerKey.set(hint, { intent, goal: fill(spec.goal, dests.map((d) => d.name), travelers) });

  const events: Ev[] = [];
  let t = startMs;
  let userId = actor.userId;
  const base = (): Ev => ({
    event_id: uuid(rng),
    timestamp: new Date(t).toISOString(),
    transport_session_id: transport,
    user_id: userId,
    anonymous_id: actor.anonymousId,
    client: c.client,
    client_name: c.name,
    client_version: "1.0.0",
    sdk_version: "0.1.0",
    is_synthetic: synthetic,
  });
  const step = (lo: number, hi: number) => (t += between(rng, lo, hi) * 1000);
  const call = (tool: string, args: Record<string, unknown>, o: Partial<Ev> = {}) => {
    step(4, 70);
    events.push({
      ...base(),
      type: "tool_call",
      tool_name: tool,
      args: JSON.stringify(args),
      intent_hint: hint,
      duration_ms: between(rng, 80, tool === "search_trips" ? 1200 : 400),
      is_error: false,
      error_message: null,
      result_size: between(rng, 400, 4200),
      ...o,
    });
  };
  const widget = (action: string | null) => {
    step(2, 40);
    events.push({ ...base(), type: action ? "widget_action" : "widget_view", widget_id: "trip-planner", action, properties: {} });
  };

  events.push({ ...base(), type: "session_start" });
  if (userId) {
    t += 3;
    events.push({ ...base(), type: "identify", traits: {} });
  }

  // Search: sometimes for a city the app doesn't cover.
  const searches = between(rng, spec.searches[0], spec.searches[1]);
  let found = false;
  for (let i = 0; i < searches; i++) {
    if (rng() < 0.05) {
      const city = pick(rng, UNSUPPORTED);
      call("search_trips", { destination: city, travelers }, { is_error: true, error_message: `No trips for "${city}" yet.`, result_size: 120 });
    } else {
      call("search_trips", { destination: dests[i % dests.length]!.name, travelers });
      found = true;
    }
  }
  if (found && c.client !== "other" && rng() < 0.75) widget(null);

  // The agent sometimes reaches for a tool the app doesn't have.
  if (rng() < 0.12) {
    const tool = pick(rng, UNKNOWN_TOOLS);
    call(tool, { destination: dests[0]!.name }, { is_error: true, error_message: `Unknown tool: ${tool}`, unknown_tool: true, result_size: 0 });
  }
  if (!found || rng() >= spec.details) return { events, signedUp: null as string | null, client: c.client };

  const trip = `tp_${dests[0]!.code}_${between(rng, 1, 3)}`;
  if (c.client !== "other" && rng() < 0.5) widget("trip_opened");
  const fabricatedRate = recent ? 0.26 : 0.09;
  if (rng() < fabricatedRate) {
    const fake = `tp_${hex(rng, 3)}_${between(rng, 4, 9)}`;
    call("get_trip_details", { trip_id: fake, travelers }, {
      is_error: true,
      error_message: `Trip not found: ${fake}`,
      suspect_fabricated_id: true,
      fabricated_arg: "trip_id",
      result_size: 0,
    });
    // Most agents recover with the real id; some sessions end here.
    if (rng() < 0.45) return { events, signedUp: null, client: c.client };
  }
  call("get_trip_details", { trip_id: trip, travelers });

  const save = intent === "flights" && recent ? 0.24 : spec.save;
  step(20, 240);
  if (rng() >= save) return { events, signedUp: null, client: c.client };
  if (c.client !== "other" && rng() < 0.6) widget("save_clicked");
  if (rng() < 0.06) {
    const fake = `tp_${hex(rng, 3)}_${between(rng, 4, 9)}`;
    call("save_itinerary", { trip_id: fake, travelers }, {
      is_error: true,
      error_message: `Trip not found: ${fake}`,
      suspect_fabricated_id: true,
      fabricated_arg: "trip_id",
      result_size: 0,
    });
  }
  call("save_itinerary", { trip_id: trip, travelers });

  // Anonymous savers sometimes create an account: identify links the session, then signed_up.
  if (userId || rng() >= 0.5) return { events, signedUp: null, client: c.client };
  if (c.client !== "other" && rng() < 0.7) widget("signup_clicked");
  const newUser = hex(rng, 16);
  userId = newUser;
  call("create_account", { email: "[email]" }, { result_size: 80 });
  t += 2;
  events.push({ ...base(), type: "identify", traits: {} });
  t += 1;
  events.push({ ...base(), type: "track", name: "signed_up", properties: { source: "demo" }, transport_session_id: null, anonymous_id: "server" });
  return { events, signedUp: newUser, client: c.client };
}

function generate(now: Date, previousWindowEndMs: number) {
  const main = mulberry32(SEED);
  const oldest = now.getTime() - DAYS * DAY_MS;
  const latest = now.getTime() - 40 * MIN_MS; // every session has ended: labels are final
  // Identified users: some exist from the start, sign-ups join the pool as they happen.
  const pool: { id: string; fromMs: number; busy: number[] }[] = [];
  const poolRng = mulberry32(SEED + 1);
  for (let i = 0; i < 260; i++) pool.push({ id: hex(poolRng, 16), fromMs: oldest + Math.floor(poolRng() * DAYS * 0.6) * DAY_MS, busy: [] });

  const starts: number[] = [];
  for (let k = DAYS - 1; k >= 0; k--) {
    const dayStart = now.getTime() - (k + 1) * DAY_MS;
    const n = Math.round((k < 7 ? 166 : 160) + 14 * Math.sin(k * 1.3) + (main() - 0.5) * 24);
    for (let i = 0; i < n; i++) starts.push(dayStart + Math.floor(main() * DAY_MS));
  }
  starts.sort((a, b) => a - b);

  const events: Ev[] = [];
  let sessions = 0;
  let signups = 0;
  starts.forEach((rawStart, i) => {
    const startMs = Math.min(rawStart, latest - i);
    const rng = mulberry32(SEED * 31 + i);
    const recent = startMs >= previousWindowEndMs;
    const intent = weighted(
      rng,
      INTENT_KEYS.map((key) => ({ value: key, weight: INTENTS[key].weight * (recent ? RECENT_WEIGHT[key] ?? 1 : 1) })),
    );
    let actor: Actor = { userId: null, anonymousId: `anon_${hex(rng, 32)}` };
    if (rng() < 0.42) {
      // A returning user free at this time (sessions per user stay hours apart).
      const free = pool.filter((u) => u.fromMs <= startMs && u.busy.every((b) => Math.abs(b - startMs) > 3 * 3_600_000));
      const u = free.length > 0 ? free[Math.floor(rng() * free.length)]! : null;
      if (u) {
        u.busy.push(startMs);
        actor = { userId: u.id, anonymousId: `anon_${hex(rng, 32)}` };
      }
    }
    const s = genSession(rng, startMs, intent, recent, actor, rng() < 0.04);
    events.push(...s.events);
    sessions++;
    if (s.signedUp) {
      signups++;
      pool.push({ id: s.signedUp, fromMs: startMs + DAY_MS, busy: [startMs] });
    }
  });
  return { events, sessions, signups };
}

// ---------------------------------------------------------------------------------------------
// The fake Claude: real intents for seeding, the answer key for assignments, and a Briefing
// written only from numbers in its input.

const fake = createFakeIntentClaude((tool, fallback) => {
  const user = fake.calls[fake.calls.length - 1]?.user ?? "";
  if (tool === "seed_intents") {
    return { intents: INTENT_KEYS.map((k) => ({ label: INTENTS[k].label, description: INTENTS[k].description })) };
  }
  if (tool === "assign_intents") return assign(user);
  if (tool === "write_briefing") return briefing(user) ?? fallback;
  return fallback;
});

function assign(user: string) {
  const block = user.match(/<intents>([\s\S]*?)<\/intents>/)?.[1] ?? "";
  const idByLabel = new Map([...block.matchAll(/^- (\S+?): (.+?) — /gm)].map((m) => [m[2]!, m[1]!]));
  const sessions = user.split(SESSION_MARKER).slice(1);
  return {
    labels: sessions.map((chunk) => {
      const sessionId = chunk.split("\n")[0]!.trim();
      const hint = chunk.match(/ — "(.*?)"/)?.[1] ?? "";
      const answer = answerKey.get(hint);
      const intentId = answer ? idByLabel.get(INTENTS[answer.intent].label) : undefined;
      const confidence = 0.72 + (parseInt(sessionId.slice(-2), 16) % 26) / 100;
      return intentId
        ? { session_id: sessionId, goal: answer!.goal, intent_id: intentId, confidence }
        : { session_id: sessionId, goal: "Get help planning a trip", intent_id: [...idByLabel.values()][0], confidence: 0.4 };
    }),
  };
}

type BriefCard = Record<string, unknown> & { kind: string };
const pct = (rate: unknown) => `${Math.round(Number(rate) * 100)}%`;
const n = (v: unknown) => Number(v).toLocaleString("en-US");
const CLIENT_NAMES: Record<string, string> = { chatgpt: "ChatGPT", claude: "Claude", other: "other clients" };
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

function briefing(user: string) {
  const json = user.match(/<input>([\s\S]*?)<\/input>/)?.[1];
  if (!json) return null;
  const input = JSON.parse(json) as { currentSessions: number; previousSessions: number; sessionsChangePct: number | null; cards: BriefCard[] };
  const change = input.sessionsChangePct;
  const headline =
    change === null || change === 0
      ? `Steady week: ${n(input.currentSessions)} sessions, level with the week before`
      : `Sessions ${change > 0 ? "up" : "down"} ${Math.abs(change)}% to ${n(input.currentSessions)} this week, led by the changes below`;
  return { headline, cards: input.cards.map(briefCard) };
}

function briefCard(c: BriefCard): { kind: string; title: string; body: string } {
  const card = (title: string, body: string) => ({ kind: c.kind, title: clip(title, 60), body: clip(body, 220) });
  switch (c.kind) {
    case "intent_growth": {
      const up = Number(c.sessions) > Number(c.prevSessions);
      return card(
        `${c.label} ${up ? "is picking up" : "is cooling off"}`,
        `${n(c.sessions)} sessions this week against ${n(c.prevSessions)} the week before (${up ? "up" : "down"} ${Math.abs(Number(c.changePct))}%). ${up ? "Worth checking that its funnel keeps up." : "Check whether something changed for these users."}`,
      );
    }
    case "new_intent":
      return card(`New: ${c.label}`, `${n(c.sessions)} sessions this week for a goal nobody had the week before.`);
    case "funnel_dropoff": {
      const worse = Number(c.curRate) < Number(c.prevRate);
      const issues = worse && Number(c.flaggedOrErrored) > 0 ? ` ${n(c.flaggedOrErrored)} of the ${c.unit} that stopped hit an error or a flagged call.` : "";
      return card(
        `${worse ? "Fewer" : "More"} ${c.unit} reach ${c.step}`,
        `${pct(c.curRate)} of ${n(c.sessions)} ${c.unit} moved on to ${c.step}, ${worse ? "down" : "up"} from ${pct(c.prevRate)}.${issues}`,
      );
    }
    case "client_difference": {
      if (c.metric === "conversion") {
        const leader = c.leader as { client: string; rate: number; converted: number; users: number };
        const trailer = c.trailer as { client: string; rate: number };
        return card(
          `${CLIENT_NAMES[leader.client]} users convert best`,
          `${pct(leader.rate)} of identified ${CLIENT_NAMES[leader.client]} users did ${c.event} (${n(leader.converted)} of ${n(leader.users)}), against ${pct(trailer.rate)} on ${CLIENT_NAMES[trailer.client]}.`,
        );
      }
      const up = Number(c.sessions) > Number(c.prevSessions);
      return card(
        `${CLIENT_NAMES[String(c.client)]} traffic ${up ? "grew" : "fell"}`,
        `${n(c.sessions)} sessions from ${CLIENT_NAMES[String(c.client)]} this week, against ${n(c.prevSessions)} the week before.`,
      );
    }
    default:
      return card("Worth a look", "This changed noticeably against the week before.");
  }
}

// ---------------------------------------------------------------------------------------------
// Postgres: user, workspace, projects.

async function ensureUiUser(): Promise<string> {
  const db = getDb();
  const [existing] = await db.select({ id: user.id }).from(user).where(eq(user.email, UI_EMAIL)).limit(1);
  const userId = existing?.id ?? `usr_ui_${nanoid(10)}`;
  if (!existing) await db.insert(user).values({ id: userId, name: "UI Fixture", email: UI_EMAIL, emailVerified: true });
  // The user's first workspace is the one sessions pick as active, so the projects go there.
  const [first] = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId))
    .orderBy(asc(member.createdAt))
    .limit(1);
  if (first) return first.organizationId;
  const orgId = `org_ui_${nanoid(10)}`;
  const createdAt = new Date();
  await db.insert(organization).values({ id: orgId, name: "UI Fixture's workspace", slug: `ws-ui-${nanoid(8).toLowerCase()}`, createdAt });
  await db.insert(member).values({ id: `mem_ui_${nanoid(10)}`, organizationId: orgId, userId, role: "owner", createdAt });
  return orgId;
}

async function resetProjects(orgId: string) {
  const ids = [FIXTURE_ID, EMPTY_ID];
  const db = getDb();
  await db.delete(apiKeys).where(inArray(apiKeys.projectId, ids));
  await db.delete(projects).where(inArray(projects.id, ids)); // cascades funnels, intents, insights, usage
  for (const table of ["events", "session_intents", "ingest_rejections"]) {
    await getClickHouse().command({
      query: `ALTER TABLE ${table} DELETE WHERE project_id IN {ids:Array(String)}`,
      query_params: { ids },
      clickhouse_settings: { mutations_sync: "2" },
    });
  }
  const t = Date.now();
  await db.insert(projects).values([
    { id: FIXTURE_ID, name: FIXTURE_NAME, organizationId: orgId, createdAt: new Date(t - 1000) },
    { id: EMPTY_ID, name: EMPTY_NAME, organizationId: orgId, createdAt: new Date(t) },
  ]);
}

async function ingest(events: Ev[], now: Date) {
  for (let i = 0; i < events.length; i += 500) {
    const r = await processBody({
      projectId: FIXTURE_ID,
      kind: "secret",
      bodyText: JSON.stringify({ schema_version: 1, events: events.slice(i, i + 500) }),
      now,
    });
    if (r.status !== 200 || !("accepted" in r.body) || r.body.rejected.length > 0) {
      throw new Error(`ingest failed: ${JSON.stringify(r.body).slice(0, 500)}`);
    }
  }
}

// ---------------------------------------------------------------------------------------------

const now = new Date();
const windows = insightWindows(now);

const orgId = await ensureUiUser();
await resetProjects(orgId);

const data = generate(now, windows.previous.to.getTime());
await ingest(data.events, now);

await setKeyConversion(FIXTURE_ID, "signed_up");
const main = await createFunnel(FIXTURE_ID, DEFAULT_FUNNEL);
await createFunnel(FIXTURE_ID, {
  name: "Details → Save (per user)",
  steps: [
    { kind: "tool", tool: "get_trip_details" },
    { kind: "tool", tool: "save_itinerary" },
  ],
  windowKind: "user",
  windowDays: 7,
});
await setDefaultFunnel(FIXTURE_ID, main.id);

const labelled = await runBacklog({
  label: () => labelProject({ claude: fake }, FIXTURE_ID, { maxBatches: 50, ignoreBudget: true }),
  pending: () => countPending(FIXTURE_ID),
});
await refreshInsights({ claude: fake }, FIXTURE_ID, { rewrite: true, now });

const [stats] = await run<{ sessions: string; labelled: string; calls: string; flagged: string; users: string }>(
  `WITH ${SESSIONS_CTE}
   SELECT count() AS sessions, countIf(intent_id != '') AS labelled,
          (SELECT count() FROM events WHERE project_id = {projectId:String} AND type = 'tool_call') AS calls,
          (SELECT countIf(unknown_tool OR suspect_fabricated_id) FROM events WHERE project_id = {projectId:String} AND type = 'tool_call') AS flagged,
          uniqExactIf(actor, user_id IS NOT NULL) AS users
   FROM sessions`,
  { projectId: FIXTURE_ID },
);
const brief = await getInsights(FIXTURE_ID, windows.windowEnd);

console.log(`${FIXTURE_ID} ("${FIXTURE_NAME}") and ${EMPTY_ID} are owned by ${UI_EMAIL}.`);
console.log(`Events: ${data.events.length} (${data.sessions} sessions generated, ${data.signups} sign-ups).`);
console.log(
  `Sessions: ${stats?.sessions}, labelled: ${stats?.labelled} (${labelled.runs} runs), identified users: ${stats?.users}, ` +
    `tool calls: ${stats?.calls}, flagged: ${stats?.flagged} (${((Number(stats?.flagged) / Number(stats?.calls)) * 100).toFixed(1)}%).`,
);
console.log(`Briefing (${brief?.writtenBy}): ${brief?.payload.headline}`);
for (const c of brief?.payload.cards ?? []) console.log(`  - [${c.kind}] ${c.title}: ${c.body}`);
process.exit(0);
