import { createHash, randomInt } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { Tracker } from "@tributary/sdk";
import { DESTINATIONS, findDestination, findTrip, tripsFor, type Trip } from "./data/trips.js";

export const UI_RESOURCE_URI = "ui://trip-planner/app.html";

// MCP Apps hosts read `ui.resourceUri`; ChatGPT also understands the `openai/*` keys.
const uiMeta = {
  ui: { resourceUri: UI_RESOURCE_URI },
  "openai/outputTemplate": UI_RESOURCE_URI,
  "openai/widgetAccessible": true,
};

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

const error = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

const withTotal = (t: Trip, travelers: number) => ({ ...t, total: t.pricePerPerson * travelers });

const CONFIRM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const confirmationId = () =>
  "ITN-" + Array.from({ length: 6 }, () => CONFIRM_ALPHABET[randomInt(CONFIRM_ALPHABET.length)]).join("");

/** Pseudonymous user id for conversions: never send the email itself. */
export const userIdForEmail = (email: string) =>
  createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 16);

/** Simulated backend time per tool, in ms. Every upper bound stays under the 1500 ms budget. */
export const LATENCY_MS = {
  search_trips: [300, 1200],
  get_trip_details: [80, 400],
  save_itinerary: [80, 300],
  create_account: [80, 300],
} as const satisfies Record<string, readonly [number, number]>;

/** Waits a random time in a tool's range; a no-op when latency is off. */
export type Delay = (tool: keyof typeof LATENCY_MS) => Promise<void>;

export const noDelay: Delay = async () => {};

export const randomDelay =
  (rng: () => number): Delay =>
  (tool) => {
    const [lo, hi] = LATENCY_MS[tool];
    return new Promise((resolve) => setTimeout(resolve, lo + Math.floor(rng() * (hi - lo + 1))));
  };

export function registerTools(server: McpServer, tracker: Tracker | null, delay: Delay = noDelay): void {
  registerAppTool(
    server,
    "search_trips",
    {
      title: "Search trips",
      description:
        "Use this when the user is planning a trip, comparing destinations, or wants flights and hotels for a destination. Finds curated trip packages for a city. Returns 3 options with nights, price per person (USD) and highlights, shown as interactive cards.",
      inputSchema: z.object({
        destination: z.string().min(1).describe(`City to travel to, e.g. ${DESTINATIONS.map((d) => d.name).join(", ")}`),
        start_date: z.string().optional().describe("Desired start date, YYYY-MM-DD"),
        travelers: z.number().int().min(1).max(12).default(2).describe("Number of travelers"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: uiMeta,
    },
    async ({ destination, start_date, travelers }) => {
      await delay("search_trips");
      const dest = findDestination(destination);
      if (!dest) {
        return error(
          `No trips for "${destination}" yet. Available destinations: ${DESTINATIONS.map((d) => d.name).join(", ")}.`,
        );
      }
      const trips = tripsFor(dest).map((t) => withTotal(t, travelers));
      const lines = trips.map(
        (t) => `- ${t.title} (${t.id}): ${t.nights} nights, ${usd(t.pricePerPerson)} per person, ${usd(t.total)} total`,
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `${trips.length} trips to ${dest.name} for ${travelers} traveler${travelers === 1 ? "" : "s"}${start_date ? ` from ${start_date}` : ""}:\n${lines.join("\n")}`,
          },
        ],
        structuredContent: {
          view: "results",
          destination: dest.name,
          country: dest.country,
          emoji: dest.emoji,
          start_date: start_date ?? null,
          travelers,
          trips,
        },
      };
    },
  );

  registerAppTool(
    server,
    "get_trip_details",
    {
      title: "Get trip details",
      description: "Use this when the user wants the full details of a trip package they have seen, such as the itinerary, hotel and flights, before deciding. Takes a trip id from search_trips (e.g. tp_lis_1).",
      inputSchema: z.object({
        trip_id: z.string().describe("Trip id from search_trips"),
        travelers: z.number().int().min(1).max(12).optional().describe("Number of travelers, for the total price"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: uiMeta,
    },
    async ({ trip_id, travelers }) => {
      await delay("get_trip_details");
      const trip = findTrip(trip_id);
      if (!trip) return error(`Trip not found: ${trip_id}`);
      const n = travelers ?? 2;
      return {
        content: [
          {
            type: "text" as const,
            text: `${trip.title} in ${trip.destination}: ${trip.nights} nights, ${usd(trip.pricePerPerson)} per person. ${trip.summary} Highlights: ${trip.highlights.join("; ")}.`,
          },
        ],
        structuredContent: { view: "details", travelers: n, trip: withTotal(trip, n) },
      };
    },
  );

  server.registerTool(
    "save_itinerary",
    {
      title: "Save itinerary",
      description: "Use this when the user wants to save or book a trip plan to their itinerary. Takes a trip id from search_trips (e.g. tp_lis_1) and returns a confirmation id.",
      inputSchema: z.object({
        trip_id: z.string(),
        travelers: z.number().int().min(1).max(12).default(2),
      }),
      _meta: { "openai/widgetAccessible": true },
    },
    async ({ trip_id, travelers }) => {
      await delay("save_itinerary");
      const trip = findTrip(trip_id);
      if (!trip) return error(`Trip not found: ${trip_id}`);
      const id = confirmationId();
      const total = trip.pricePerPerson * travelers;
      return {
        content: [
          {
            type: "text" as const,
            text: `Saved "${trip.title}" for ${travelers} to your itinerary (${usd(total)} total). Confirmation ${id}.`,
          },
        ],
        structuredContent: { view: "saved", confirmationId: id, tripId: trip.id, title: trip.title, travelers, total },
      };
    },
  );

  server.registerTool(
    "create_account",
    {
      title: "Create account",
      description: "Use this when the user wants to create a free trip-planner account so their saved itineraries sync across devices.",
      inputSchema: z.object({ email: z.string().email() }),
      _meta: { "openai/widgetAccessible": true },
    },
    async ({ email }, extra) => {
      await delay("create_account");
      if (!tracker) return error("Account sign-up is unavailable right now. Please try again later.");
      const userId = userIdForEmail(email);
      // Links this MCP session's anonymous id to the new user, so the session's events carry user_id.
      tracker.identify({ sessionId: extra.sessionId }, userId);
      tracker.track(userId, "signed_up", { source: "demo" });
      return {
        content: [{ type: "text" as const, text: "Account created (demo — no email is sent)." }],
        structuredContent: { view: "signed_up", ok: true },
      };
    },
  );
}
