// Deletes the sample project's events ingested before a cutoff: the old scripted sample data and
// earlier daily runs, once a backfill has replaced them. Run with --before = the backfill's start.
//   pnpm --filter web retire-sample-script --before 2026-11-27T09:00:00Z [--yes]
import { parseArgs } from "node:util";
import { SAMPLE_PROJECT_ID } from "../src/server/sample/public";
import { checkRetireCutoff, countEventsBefore, deleteEventsBefore, retireTargetCheck } from "../src/server/sample/retire";

const { values } = parseArgs({
  options: {
    before: { type: "string" },
    yes: { type: "boolean", default: false },
  },
});

const cutoff = checkRetireCutoff(values.before, new Date());
if (!cutoff.ok) {
  console.error(cutoff.message);
  console.error("Usage: pnpm --filter web retire-sample-script --before <ISO time> [--yes]");
  process.exit(1);
}

// Step 1 (read-only, no --yes needed): print the host and the count. Step 2: delete with --yes.
const target = retireTargetCheck(process.env, process.argv.slice(2));
console.log(`ClickHouse host: ${target.clickhouseHost}`);
if (!target.count.ok) {
  console.error(target.count.message);
  process.exit(1);
}

const before = cutoff.before;
const n = await countEventsBefore(SAMPLE_PROJECT_ID, before);
console.log(`${SAMPLE_PROJECT_ID}: ${n} events received before ${before.toISOString()}.`);
if (!values.yes) {
  console.log("Nothing deleted. Check the host and the count above, then re-run with --yes to delete them.");
  process.exit(0);
}
if (!target.remove.ok) {
  console.error(target.remove.message);
  process.exit(1);
}
await deleteEventsBefore(SAMPLE_PROJECT_ID, before);
console.log(`Deleted. ${SAMPLE_PROJECT_ID} now has ${await countEventsBefore(SAMPLE_PROJECT_ID, before)} events received before the cutoff.`);
process.exit(0);
