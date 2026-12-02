import { parseArgs } from "node:util";
import { getDb } from "../src/server/db/client";
import { projects } from "../src/server/db/schema";
import { createProjectKey } from "../src/server/keys";

const USAGE = 'Usage: pnpm --filter web create-project "<name>" --org <organization id>';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { org: { type: "string" } },
});
const name = positionals[0];
if (!name || !values.org) {
  console.error(USAGE);
  process.exit(1);
}

const [project] = await getDb()
  .insert(projects)
  .values({ name, organizationId: values.org })
  .returning();
const key = await createProjectKey(project.id);
console.log(`Project ID: ${project.id}`);
console.log(`Key:        ${key}`);
console.log("Store the key now; it is not shown again.");
process.exit(0);
