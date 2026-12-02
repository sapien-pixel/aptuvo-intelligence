// Creates (or repairs) the read-only sample project row and its default funnel. Writes no events:
// the sample project's data comes from the traffic simulator.
//   pnpm --filter web ensure-sample-project [--yes]
import { parseArgs } from "node:util";
import { getDb } from "../src/server/db/client";
import { projects } from "../src/server/db/schema";
import { seedDefaultFunnel } from "../src/server/funnels-store";
import { SAMPLE_PROJECT_ID } from "../src/server/sample/public";
import { seedTargetCheck } from "../src/server/sample/seed-target";

const SAMPLE_NAME = "Sample: Trip Planner";

parseArgs({ options: { yes: { type: "boolean", default: false } } });

const target = seedTargetCheck(process.env, process.argv.slice(2), { postgresOnly: true });
console.log(`Postgres host: ${target.postgresHost}`);
if (!target.ok) {
  console.error(target.message);
  process.exit(1);
}

await getDb()
  .insert(projects)
  .values({ id: SAMPLE_PROJECT_ID, name: SAMPLE_NAME, organizationId: null, isSample: true, keyConversionEvent: "signed_up" })
  .onConflictDoUpdate({
    target: projects.id,
    set: { name: SAMPLE_NAME, organizationId: null, isSample: true, keyConversionEvent: "signed_up" },
  });
await seedDefaultFunnel(SAMPLE_PROJECT_ID);
console.log(`${SAMPLE_PROJECT_ID} ("${SAMPLE_NAME}") is in place with its default funnel.`);
process.exit(0);
