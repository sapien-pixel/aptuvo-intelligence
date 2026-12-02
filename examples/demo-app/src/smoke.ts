// Calls the running demo server like a host would.
//   pnpm --filter demo-app smoke [--client claude|chatgpt]     (DEMO_URL defaults to http://localhost:8787/mcp)
import { parseArgs } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const CLIENT_NAMES = { claude: "claude-ai", chatgpt: "openai-mcp" } as const;

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"), // tolerate `pnpm smoke -- --client x`
  options: { client: { type: "string", default: "claude" } },
});
const kind = values.client as keyof typeof CLIENT_NAMES;
if (!Object.hasOwn(CLIENT_NAMES, kind)) {
  console.error("--client must be claude or chatgpt");
  process.exit(1);
}

const url = process.env.DEMO_URL ?? "http://localhost:8787/mcp";
const client = new Client({ name: CLIENT_NAMES[kind], version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
console.log(`connected to ${url} as ${CLIENT_NAMES[kind]}`);

const show = (label: string, r: unknown) => console.log(`${label} ->`, JSON.stringify(r).slice(0, 300));

const search = await client.callTool({
  name: "search_trips",
  arguments: { destination: "Lisbon", travelers: 2, intent: "Plan a long weekend in Lisbon for two" },
});
show("search_trips", search);
const trips = (search.structuredContent as { trips?: Array<{ id: string }> } | undefined)?.trips ?? [];
const tripId = trips[0]?.id ?? "tp_lis_1";

show("get_trip_details", await client.callTool({ name: "get_trip_details", arguments: { trip_id: tripId, travelers: 2 } }));
show("save_itinerary", await client.callTool({ name: "save_itinerary", arguments: { trip_id: tripId, travelers: 2 } }));
show("get_trip_details(nope)", await client.callTool({ name: "get_trip_details", arguments: { trip_id: "nope" } }));

await client.close();
process.exit(0);
