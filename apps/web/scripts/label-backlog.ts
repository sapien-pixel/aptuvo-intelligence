// Labels a project's whole backlog of unlabelled sessions, ignoring the daily token budget.
//   pnpm --filter web label-backlog --project <id> [--yes]
// Without --yes it only prints the target host, the pending count and a cost estimate.
import { parseArgs } from "node:util";
import { getClaude } from "../src/server/ai/claude";
import { estimateBacklog, runBacklog } from "../src/server/intents/backlog";
import { labelProject } from "../src/server/intents/label";
import { countPending } from "../src/server/intents/pending";
import { seedTargetCheck } from "../src/server/sample/seed-target";

const { values } = parseArgs({
  options: { project: { type: "string" }, yes: { type: "boolean", default: false } },
});
if (!values.project) {
  console.error("Usage: pnpm --filter web label-backlog --project <id> [--yes]");
  process.exit(1);
}
const projectId = values.project;

// The read-only preview needs no --yes, but a non-local target must still be set explicitly, so
// the check runs as if --yes were given; the real --yes gate is below.
const target = seedTargetCheck(process.env, [...process.argv.slice(2), "--yes"]);
console.log(`Postgres host: ${target.postgresHost}`);
console.log(`ClickHouse host: ${target.clickhouseHost}`);
if (!target.ok) {
  console.error(target.message);
  process.exit(1);
}

const est = await estimateBacklog(projectId);
console.log(
  `${projectId}: ${est.sessions} sessions pending in ~${est.batches} batches ` +
    `(~${est.inputTokens} input + ${est.outputTokens} output tokens, about $${est.usd.toFixed(3)}).`,
);
if (!values.yes) {
  console.log("Nothing labelled. Check the host and the estimate above, then re-run with --yes.");
  process.exit(0);
}

const claude = getClaude();
if (!claude) {
  console.error("Labelling needs ANTHROPIC_API_KEY (and INTENTS_ENABLED must not be false).");
  process.exit(1);
}
const result = await runBacklog({
  label: () => labelProject({ claude }, projectId, { maxBatches: 10, ignoreBudget: true }),
  pending: () => countPending(projectId),
  log: console.log,
});
console.log(`Finished: ${result.labelled} labelled in ${result.runs} runs (${result.stoppedBy}); ${await countPending(projectId)} still pending.`);
process.exit(0);
