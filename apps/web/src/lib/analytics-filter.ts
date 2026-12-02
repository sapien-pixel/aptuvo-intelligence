import { isPublicDemoPath } from "@/server/sample/public";

// The real routes only (app/sign-in/**): a wildcard would pass `/sign-in/<anything typed in>`.
const KEPT_EXACT = new Set(["/", "/privacy", "/projects", "/sign-in", "/sign-in/check-email", "/sign-in/error"]);

function isKeptPath(pathname: string): boolean {
  return KEPT_EXACT.has(pathname) || isPublicDemoPath(pathname);
}

/**
 * Vercel Web Analytics `beforeSend` URL rewrite. Returns the URL without its query and hash,
 * or null (drop the event) for anything outside the keep-list or unparseable. Every other
 * `/p/...` path carries a private project id, so it is dropped, not redacted. The query goes
 * too: `/sign-in?next=/p/<private id>` holds one.
 */
export function filterAnalyticsUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  // Opaque origins (file:, data:) would print as "null/...".
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!isKeptPath(parsed.pathname)) return null;
  return `${parsed.origin}${parsed.pathname}`;
}
