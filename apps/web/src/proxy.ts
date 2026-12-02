import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";
import { checkRateLimit, type RateResult } from "./server/ingest/rate-limit";
import { hasEncodedProjectId, isPublicDemoPath } from "./server/sample/public";

type ProxyDeps = { check: (kind: "demo-ip", id: string) => Promise<RateResult> };

// Keep the public demo (and every other project page) out of search results.
function withNoindex(res: NextResponse, pathname: string): NextResponse {
  if (pathname === "/p" || pathname.startsWith("/p/")) res.headers.set("X-Robots-Tag", "noindex");
  return res;
}

const TOO_MANY = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Too many requests</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>Too many requests</h1><p>The demo is getting a lot of traffic from your network. Please wait a moment and try again.</p></body></html>`;

export function proxyWith({ check }: ProxyDeps) {
  return async function proxy(request: NextRequest): Promise<NextResponse> {
    const { pathname, search } = request.nextUrl;
    // No real project id is ever percent-encoded, and an encoded one would dodge the demo limiter.
    if (hasEncodedProjectId(pathname)) {
      return withNoindex(new NextResponse("Not found", { status: 404 }), pathname);
    }

    // Before the cookie check: a made-up cookie is not a session, so on the demo everyone is limited.
    if (isPublicDemoPath(pathname)) {
      // Same client-IP read as the magic-link limiter in server/auth.ts.
      const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
      let result: RateResult = { ok: true };
      try {
        result = await check("demo-ip", ip);
      } catch {
        // Fail open: a broken limiter must not take the demo down.
      }
      if (!result.ok) {
        const res = new NextResponse(TOO_MANY, {
          status: 429,
          headers: { "Content-Type": "text/html; charset=utf-8", "Retry-After": String(result.retryAfterSec) },
        });
        return withNoindex(res, pathname);
      }
      return withNoindex(NextResponse.next(), pathname);
    }

    // Optimistic check only (cookie present). Pages still verify the session server-side.
    if (getSessionCookie(request)) return withNoindex(NextResponse.next(), pathname);

    const url = new URL("/sign-in", request.url);
    url.searchParams.set("next", pathname + search);
    return NextResponse.redirect(url);
  };
}

export const proxy = proxyWith({ check: (kind, id) => checkRateLimit(kind, id) });

export const config = {
  matcher: ["/p/:path*", "/projects", "/projects/:path*"],
};
