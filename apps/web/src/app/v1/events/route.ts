import { createHash } from "node:crypto";
import { authenticate, bearerKey, processBody } from "@/server/ingest/handle-ingest";
import { checkRateLimit } from "@/server/ingest/rate-limit";
import { readBodyCapped } from "@/server/ingest/read-body";

const CORS = { "Access-Control-Allow-Origin": "*" };

export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      ...CORS,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Max-Age": "86400",
    },
  });
}

const json = (body: unknown, status: number, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...CORS, ...extra } });

const limited = (retryAfterSec: number) =>
  json({ error: "rate limit exceeded" }, 429, { "Retry-After": String(retryAfterSec) });

export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const ipLimit = await checkRateLimit("ip", ip);
  if (!ipLimit.ok) return limited(ipLimit.retryAfterSec);

  const authorization = req.headers.get("authorization");
  const auth = await authenticate(authorization);
  if (!auth) return json({ error: "invalid or missing API key" }, 401);

  const keyId = createHash("sha256").update(bearerKey(authorization)!).digest("hex").slice(0, 16);
  const keyLimit = await checkRateLimit("key", keyId);
  if (!keyLimit.ok) return limited(keyLimit.retryAfterSec);

  const body = await readBodyCapped(req);
  if (!body.ok) return json({ error: "body exceeds 1 MB" }, 413);

  const { status, body: out } = await processBody({ ...auth, bodyText: body.text });
  return json(out, status);
}
