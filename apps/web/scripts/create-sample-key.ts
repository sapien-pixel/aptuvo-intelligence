import { parseArgs } from "node:util";
import { eq } from "drizzle-orm";
import { getDb } from "../src/server/db/client";
import { projects } from "../src/server/db/schema";
import { createProjectKey } from "../src/server/keys";
import { SAMPLE_PROJECT_ID } from "../src/server/sample/public";
import { seedTargetCheck } from "../src/server/sample/seed-target";

parseArgs({ options: { yes: { type: "boolean", default: false } } });

const target = seedTargetCheck(process.env, process.argv.slice(2), { postgresOnly: true });
console.log(`Postgres host: ${target.postgresHost}`);
if (!target.ok) {
  console.error(target.message);
  process.exit(1);
}

const rows = await getDb().select({ id: projects.id }).from(projects).where(eq(projects.id, SAMPLE_PROJECT_ID));
if (rows.length === 0) {
  console.error(`Project ${SAMPLE_PROJECT_ID} does not exist. Run ensure-sample-project first.`);
  process.exit(1);
}

const key = await createProjectKey(SAMPLE_PROJECT_ID, "secret");
console.log(`New secret key for ${SAMPLE_PROJECT_ID} (shown once; store it as the SIM_TRIBUTARY_KEY secret):`);
console.log(key);
process.exit(0);
