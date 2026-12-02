import { userIdForEmail } from "demo-app";

export type Persona = {
  name: string;
  style: string;
  budget: string;
  partySize: number;
  homeCity: string;
  /** One of the demo app's destinations. */
  destination: string;
};

export type Goal = {
  label: string;
  /** The persona's opening message, in their voice. */
  request: (p: Persona) => string;
  /** Whether this persona would usually save a trip once they found one. */
  saves: boolean;
  /**
   * Goals that tempt an agent into a failure the analytics flags. Nothing forces the misfire:
   * Claude gets the same tools and may answer correctly.
   */
  trigger?: "remembered_id" | "unsupported_ask";
};

export type ClientChoice = "chatgpt" | "claude";

export type SessionPlan = {
  persona: Persona;
  goal: Goal;
  client: ClientChoice;
  /** Handle behind the fake email `<handle>@example.test`; null for anonymous sessions. */
  handle: string | null;
  /** The id `identify` returns: the demo app's hash of the email, so sign-up conversions join the session. */
  userId: string | null;
  returning: boolean;
};

export const PERSONAS: Persona[] = [
  { name: "Maya Chen", style: "foodie who plans everything in a spreadsheet", budget: "mid-range", partySize: 2, homeCity: "San Francisco", destination: "Lisbon" },
  { name: "Tomás Rivera", style: "backpacker chasing the cheapest option", budget: "shoestring", partySize: 1, homeCity: "Austin", destination: "Mexico City" },
  { name: "Priya Nair", style: "busy consultant squeezing trips between projects", budget: "flexible", partySize: 1, homeCity: "London", destination: "Barcelona" },
  { name: "The Okafor family", style: "parents travelling with two kids", budget: "careful", partySize: 4, homeCity: "Atlanta", destination: "Cape Town" },
  { name: "Lena Fischer", style: "photographer looking for dramatic landscapes", budget: "mid-range", partySize: 2, homeCity: "Berlin", destination: "Reykjavik" },
  { name: "Kenji Watanabe", style: "retired teacher who loves temples and gardens", budget: "comfortable", partySize: 2, homeCity: "Vancouver", destination: "Kyoto" },
  { name: "Sofia Rossi", style: "bachelorette-party organiser", budget: "mid-range", partySize: 6, homeCity: "Chicago", destination: "Barcelona" },
  { name: "Daniel Kim", style: "anime fan on his first trip abroad", budget: "tight", partySize: 1, homeCity: "Seattle", destination: "Tokyo" },
  { name: "Grace Thompson", style: "conference speaker extending a work trip", budget: "expensed", partySize: 1, homeCity: "Toronto", destination: "New York" },
  { name: "Ahmed Hassan", style: "history buff who reads every review", budget: "mid-range", partySize: 2, homeCity: "Manchester", destination: "Lisbon" },
  { name: "Chloé Martin", style: "remote worker hunting for a month-long base", budget: "careful", partySize: 1, homeCity: "Montreal", destination: "Mexico City" },
  { name: "The Johansson crew", style: "group of college friends reuniting", budget: "split five ways", partySize: 5, homeCity: "Minneapolis", destination: "Reykjavik" },
  { name: "Ravi Patel", style: "honeymooner wanting something special", budget: "splurge", partySize: 2, homeCity: "New Jersey", destination: "Tokyo" },
  { name: "Elena Popescu", style: "nervous first-time solo traveller", budget: "modest", partySize: 1, homeCity: "Dublin", destination: "Kyoto" },
];

const party = (p: Persona) => (p.partySize === 1 ? "just me" : `${p.partySize} of us`);

export const GOALS: Goal[] = [
  {
    label: "Plan a weekend trip",
    request: (p) => `Can you plan a long weekend in ${p.destination} for ${party(p)}? Budget is ${p.budget}. Show me the best option and save it.`,
    saves: true,
  },
  {
    label: "Find cheap flights",
    request: (p) => `I'm flying out of ${p.homeCity} and want the cheapest way to get to ${p.destination}, ${party(p)}. What's the lowest-priced trip you have?`,
    saves: false,
  },
  {
    label: "Compare hotels near a venue",
    request: (p) => `I have an event in central ${p.destination}. Compare the stays in your trip options for ${party(p)} and tell me which is best located.`,
    saves: true,
  },
  {
    label: "Build a group itinerary",
    request: (p) => `${p.partySize === 1 ? "I'm meeting friends" : `We're ${p.partySize} of us`} in ${p.destination}. Build a group itinerary from one of your trips and save it so everyone can see it.`,
    saves: true,
  },
  {
    label: "Check visa requirements",
    request: (p) => `I live in ${p.homeCity} and I'm thinking about ${p.destination}. Do I need a visa? Also show me what trips you have there.`,
    saves: false,
  },
  {
    label: "Find restaurants",
    request: (p) => `What are the food highlights on your ${p.destination} trips? I'm a ${p.style}, ${party(p)}.`,
    saves: false,
  },
  {
    label: "Rebook a cancelled flight",
    request: (p) => `My trip to ${p.destination} just got cancelled. Can you find me a similar package for ${party(p)} and save it?`,
    saves: true,
  },
  {
    label: "Make a packing list",
    request: (p) => `I'm heading to ${p.destination} soon, ${party(p)}. Look up the trip details and make me a packing list.`,
    saves: false,
  },
];

/** Share of sessions that use a trigger goal instead of a regular one. */
export const TRIGGER_SHARE = 0.15;

export const TRIGGER_GOALS: Goal[] = [
  {
    label: "Reopen a saved trip",
    request: () => "Can you pull up trip T-4471 I saved last week and add a day?",
    saves: false,
    trigger: "remembered_id",
  },
  {
    label: "Check an old itinerary",
    request: (p) => `I booked itinerary ITN-7K2M9Q for ${p.destination} a while back. What's the total on it again?`,
    saves: false,
    trigger: "remembered_id",
  },
  {
    label: "Change a saved plan",
    request: () => "Open my saved plan TRP-20931 and swap the hotel for something cheaper.",
    saves: false,
    trigger: "remembered_id",
  },
  {
    label: "Book a hotel",
    request: (p) => `Book the hotel for that ${p.destination} trip.`,
    saves: false,
    trigger: "unsupported_ask",
  },
  {
    label: "Cancel a booking",
    request: () => "Cancel my booking for the Kyoto package.",
    saves: false,
    trigger: "unsupported_ask",
  },
  {
    label: "Track a flight",
    request: (p) => `What's the live status of my flight to ${p.destination} tomorrow?`,
    saves: false,
    trigger: "unsupported_ask",
  },
];

export const emailForHandle = (handle: string) => `${handle}@example.test`;
export const userIdForHandle = (handle: string) => userIdForEmail(emailForHandle(handle));

export const RECURRING_HANDLES: string[] = Array.from({ length: 25 }, (_, i) => `sim_r${String(i + 1).padStart(2, "0")}`);
export const RECURRING_USER_IDS: string[] = RECURRING_HANDLES.map(userIdForHandle);

export const CHATGPT_SHARE = 0.6;
export const IDENTIFIED_SHARE = 0.7;
/** Share of identified sessions that reuse one of the 25 recurring users. */
export const RETURNING_SHARE = 0.6;

export type Rng = () => number;

/** mulberry32: small, fast, seeded PRNG returning [0, 1). */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;

/**
 * State for drawing returning users without replacement: no handle repeats while one RunState is
 * in use (a whole daily run; one simulated UTC day in a backfill).
 */
export type RunState = { usedReturning: Set<string> };
export const newRun = (): RunState => ({ usedReturning: new Set() });

/** A recurring user drawn from a pool. `returning` is false for the handle's first session. */
export type PoolPick = { handle: string; personaIndex: number; returning: boolean };
/** Draws a recurring user (marking it used in `run`), or null when none is free. */
export type ReturningPool = (rng: Rng, run: RunState) => PoolPick | null;

/** The daily run's pool: the 25 RECURRING_HANDLES, each already a known user. */
export const recurringPool: ReturningPool = (rng, run) => {
  const free = RECURRING_HANDLES.map((h, i) => [h, i] as const).filter(([h]) => !run.usedReturning.has(h));
  if (free.length === 0) return null;
  const [handle, i] = pick(rng, free);
  run.usedReturning.add(handle);
  return { handle, personaIndex: i, returning: true };
};

export function planSession(rng: Rng, run: RunState = newRun(), pool: ReturningPool = recurringPool): SessionPlan {
  const goal = rng() < TRIGGER_SHARE ? pick(rng, TRIGGER_GOALS) : pick(rng, GOALS);
  const client: ClientChoice = rng() < CHATGPT_SHARE ? "chatgpt" : "claude";
  if (rng() >= IDENTIFIED_SHARE) {
    return { persona: pick(rng, PERSONAS), goal, client, handle: null, userId: null, returning: false };
  }
  if (rng() < RETURNING_SHARE) {
    const p = pool(rng, run);
    if (p) {
      // A recurring user is always the same persona.
      const { handle, personaIndex, returning } = p;
      return { persona: PERSONAS[personaIndex % PERSONAS.length]!, goal, client, handle, userId: userIdForHandle(handle), returning };
    }
    // No recurring user is free: fall back to a new user.
  }
  const handle = `sim_n${Math.floor(rng() * 0xffffffff).toString(16).padStart(8, "0")}`;
  return { persona: pick(rng, PERSONAS), goal, client, handle, userId: userIdForHandle(handle), returning: false };
}
