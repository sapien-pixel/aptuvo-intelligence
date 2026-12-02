import { BRAND } from "@tributary/schema";
import { Chip } from "@/components/chip";

/** Marks intents and goals as inferred. */
export function InferredBadge() {
  return (
    <Chip
      tone="accent"
      title={`Inferred from tool calls and the agent's stated reasons. ${BRAND.name} doesn't record the chat itself.`}
      className="ml-2 cursor-help align-middle normal-case tracking-normal"
    >
      AI-inferred
    </Chip>
  );
}
