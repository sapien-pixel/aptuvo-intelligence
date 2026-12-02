import { createHttpApp } from "./http-app.js";

// Env var names predate the Aptuvo rename and are set on the deployed demo; keep them stable.
const ENV_PREFIX = "TRIBUTARY";
const KEY_ENV = `${ENV_PREFIX}_KEY`;
const ENDPOINT_ENV = `${ENV_PREFIX}_ENDPOINT`;

const projectKey = process.env[KEY_ENV];
if (!projectKey) {
  console.error(
    `${KEY_ENV} is required (create a project and key with: pnpm --filter web create-project "Demo" --org <organization id>)`,
  );
  process.exit(1);
}
const endpoint = process.env[ENDPOINT_ENV] ?? "http://localhost:3000";
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "0.0.0.0";

const app = createHttpApp({
  tracker: {
    projectKey,
    endpoint,
    injectIntentParam: true,
    onError: (e) => console.error("tributary:", e),
  },
});

const sweep = setInterval(() => app.sweep(), 60_000);
sweep.unref();

app.server.listen(port, host, () => {
  console.log(`trip planner MCP server on http://${host}:${port}/mcp (events -> ${endpoint})`);
});

async function stop(): Promise<void> {
  clearInterval(sweep);
  app.server.close();
  await app.closeAll();
  process.exit(0);
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
