import { after } from "next/server";
import { getClaude } from "@/server/ai/claude";
import { handleWorker } from "@/server/cron";
import { env } from "@/server/env";

export const maxDuration = 60;

export async function POST(req: Request) {
  return handleWorker(req, { secret: env().CRON_SECRET, claude: getClaude(), background: after });
}
