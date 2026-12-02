import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { track, type Tracker, type TrackOptions } from "@tributary/sdk";
import { noDelay, randomDelay, registerTools, UI_RESOURCE_URI } from "./tools.js";

export { UI_RESOURCE_URI, userIdForEmail } from "./tools.js";
export { DESTINATIONS, TRIPS, type Trip } from "./data/trips.js";

export type DemoServerOptions = {
  /** When given, `track()` is applied before anything connects, and `create_account` records conversions. */
  tracker?: TrackOptions;
  /** UI HTML to serve; defaults to the built `dist/ui.html`. */
  uiHtml?: string;
  /** Simulated tool latency (see `LATENCY_MS`). On by default; off when `DEMO_LATENCY=0`. An explicit value wins over the env. */
  latency?: boolean;
  /** Random source for latency, so seeded simulator runs stay reproducible. Defaults to `Math.random`. */
  rng?: () => number;
};

export type DemoServer = { server: McpServer; tracker: Tracker | null };

const UI_FILE = new URL("../dist/ui.html", import.meta.url);

let cachedUi: string | undefined;
function defaultUiHtml(): string {
  if (cachedUi === undefined) {
    try {
      cachedUi = readFileSync(UI_FILE, "utf8");
    } catch {
      throw new Error(`UI bundle not found at ${UI_FILE.pathname}; run \`pnpm --filter demo-app build:ui\` first`);
    }
  }
  return cachedUi;
}

/** The UI bundle records the ingest endpoint it posts to; the host CSP must allow it. */
function connectDomains(html: string): string[] {
  const m = html.match(/<meta name="tributary-endpoint" content="([^"]+)"/);
  const endpoint = m?.[1] ?? process.env.TRIBUTARY_ENDPOINT ?? "http://localhost:3000";
  try {
    return [new URL(endpoint).origin];
  } catch {
    return [];
  }
}

export function createDemoServer(opts: DemoServerOptions = {}): DemoServer {
  const server = new McpServer({ name: "trip-planner", title: "Trip Planner", version: "0.2.0" });
  // track() patches connect(), so it must run before any transport is attached.
  const tracker = opts.tracker ? track(server, opts.tracker) : null;

  const latency = opts.latency ?? process.env.DEMO_LATENCY !== "0";
  registerTools(server, tracker, latency ? randomDelay(opts.rng ?? Math.random) : noDelay);

  registerAppResource(
    server,
    "Trip Planner UI",
    UI_RESOURCE_URI,
    { description: "Interactive trip cards and details", mimeType: RESOURCE_MIME_TYPE },
    async () => {
      const html = opts.uiHtml ?? defaultUiHtml();
      return {
        contents: [
          {
            uri: UI_RESOURCE_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: {
              ui: { csp: { connectDomains: connectDomains(html) }, prefersBorder: true },
              "openai/widgetCSP": { connect_domains: connectDomains(html), resource_domains: [] },
              "openai/widgetDescription": "Trip options with prices, highlights and a save button.",
            },
          },
        ],
      };
    },
  );

  return { server, tracker };
}
