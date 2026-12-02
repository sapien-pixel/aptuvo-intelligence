import { env } from "@/server/env";
import { handleDaily, projectsNeedingWork } from "@/server/cron";

export const maxDuration = 60;

export async function GET(req: Request) {
  const e = env();
  return handleDaily(req, {
    secret: e.CRON_SECRET,
    baseUrl: e.BETTER_AUTH_URL,
    fetch,
    projects: () => projectsNeedingWork(),
  });
}
