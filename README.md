# Aptuvo Intelligence

Understand behavior. Discover intent. Build what matters.

Aptuvo is product analytics for ChatGPT apps and Claude connectors: see what people ask your app to do, where the agent fails them, and which conversations turn into customers.

![Aptuvo demo: the landing page, then the public demo of a sample app with simulated users](docs/assets/aptuvo-demo.gif)

## Live demo

Open the [live demo](https://tributary-phi.vercel.app/p/prj_sample). It is a sample trip-planner app with **simulated users**: the sessions and numbers are not real people. No account is needed. This URL changes once the product has its own domain.

## Why chat analytics is different

- **Intents, not pages.** A chat has no pages or clicks. Aptuvo reads each session's tool calls and the agent's stated reason, then groups sessions into AI-inferred intents that you can rename and merge.
- **Agent failures.** Models invent IDs and call tools that don't exist. Aptuvo flags suspected made-up IDs, unknown tools and errors on the session, with error and flag rates per tool and the share of flagged sessions per intent.
- **It doesn't record the chat itself, but what it does record can quote it.** Stored: tool calls, their arguments, the agent's stated reasons, timings, result sizes, errors and flags; client and session ids (the session id is hashed in your process); and the user ids, traits, conversions and widget events you send. Tool arguments and stated reasons can quote what the user typed. The SDK masks the emails, card numbers and API keys it recognises; that is pattern matching, not a guarantee (names, addresses and free-form text are not detected), and widget events are not masked. Details: [packages/sdk/README.md](packages/sdk/README.md#privacy).

## Install

The SDK wraps your MCP server's transport. Wiring, TypeScript only (from the project's Setup page):

```ts
import { track } from "@tributary/sdk";

// Call track() before server.connect(): it wraps the transport you connect.
const tracker = track(server, { projectKey: process.env.APTUVO_KEY!, endpoint: "https://your-aptuvo-endpoint", injectIntentParam: true });
await server.connect(transport);
```

The SDK isn't on npm yet, so there is no package to install from a registry. To use it from this repo, add `"@tributary/sdk": "workspace:*"` to the `package.json` of a workspace package (as `tools/traffic-sim` does), run `pnpm i`, then `pnpm --filter @tributary/sdk build`. Options, identifying users and privacy: [packages/sdk/README.md](packages/sdk/README.md). Widget events from UI inside ChatGPT or Claude: [packages/widget/README.md](packages/widget/README.md).

## What you get

All under `/p/<project id>/`:

- **Briefing** (the project home): a plain-language summary of what changed, key numbers and top intents.
- **Intents**: what people ask for, with volume and trend.
- **Sessions**: every session as a step-by-step timeline, with failure flags.
- **Funnels**: where users drop off between steps.
- **Retention**: weekly return rates.
- **Conversions**: business outcomes you record, matched to sessions through the user id.

There are also Overview (error rates per tool), Users and Setup pages.

## Architecture

MCP server -> `@tributary/sdk` -> `/v1/events` ingest -> ClickHouse -> session views.

The web app (`apps/web`, Next.js) holds the ingest, accounts and views; shared types are in `packages/schema`, the browser reporter in `packages/widget`.

## Local development

Requires Node, pnpm and Docker.

### Setup

```sh
pnpm i
pnpm --filter "./packages/*" build     # build the workspace packages once; web and demo-app import their dist
docker compose up -d
pnpm --filter web migrate
pnpm --filter web dev                     # http://localhost:3000
```

Sign in at http://localhost:3000. When `RESEND_API_KEY` is not set, no email is sent: the magic link is printed to the server log. Create a project at `/projects` and copy its key (shown once).

To create the sample project (`prj_sample`), which anyone can open read-only once its row has `is_sample = true` (signed-out visitors included; nobody can write to it): `pnpm --filter web ensure-sample-project`. It writes no events; the sample data comes from the traffic simulator (`tools/traffic-sim`, see [docs/demo-app.md](docs/demo-app.md)).

CLI alternative to the UI: `pnpm --filter web create-project "Demo" --org <organization id>` (`--org` is required).

In another terminal, run the demo MCP server (a trip planner with an MCP Apps UI) with that key:

```sh
TRIBUTARY_KEY=<key> DEMO_PUBLISHABLE_KEY=<publishable key> pnpm --filter demo-app start   # http://localhost:8787/mcp
```

Connect any MCP client to `http://localhost:8787/mcp`, call a tool, then open
`http://localhost:3000/p/<project id>/sessions`. Other pages under `/p/<project id>/`: `overview`, `intents`, `funnels`, `retention`, `conversions`, `users`, `setup`. The Briefing is the project home, `/p/<project id>`.

Or run the scripted check (calls `search_trips`, `get_trip_details`, `save_itinerary`):

```sh
pnpm --filter demo-app smoke                    # as Claude (claude-ai)
pnpm --filter demo-app smoke -- --client chatgpt
```

Optional env: `PORT` (default 8787), `TRIBUTARY_ENDPOINT` (default `http://localhost:3000`).
`DEMO_PUBLISHABLE_KEY` and `TRIBUTARY_ENDPOINT` are embedded in the UI bundle at build time
(a dev placeholder key is used outside production); `TRIBUTARY_KEY` is only read by the server.
Inside real hosts the UI runs on an https sandbox origin, so its endpoint must be https.
Deploy: `examples/demo-app/Dockerfile` (build from the repo root) and `examples/demo-app/railway.json`.

The local ClickHouse keeps `system.query_log` (a test needs it) but disables the other chatty system logs (`metric_log`, `trace_log`, `processors_profile_log`, `text_log`) through the config in `docker-compose.yml`; they had grown to about 1 GB and filled the disk. A volume created before this change may still hold them: truncate each once with `docker compose exec clickhouse clickhouse-client -q "TRUNCATE TABLE system.trace_log"` (same for `processors_profile_log` and `text_log`).

#### OrbStack

If Docker runs through OrbStack, you may need
`unset DOCKER_HOST; export PATH="$HOME/.orbstack/bin:$PATH"` before `docker` commands.

## Deploying

See [docs/deploy.md](docs/deploy.md) for the deployment checklist (environment, ClickHouse, email, migrations). To keep the sample project fresh with a daily traffic simulation, see "Keeping the sample project fresh" there. To deploy the demo app and connect it to Claude, see [docs/demo-app.md](docs/demo-app.md).

## Tests

```sh
pnpm test        # all packages, including tests/e2e (needs docker compose up)
pnpm typecheck
pnpm lint
pnpm build
```

## Status

Early. Accounts and sign-in (magic links) exist, projects are owned by organizations, and there are no public sign-ups: it is a non-commercial personal project. The internal packages are still named `@tributary/*`, and the environment variables of the local demo app (`TRIBUTARY_KEY`, `TRIBUTARY_ENDPOINT`) keep that name.

## License

MIT. See [LICENSE](LICENSE).
