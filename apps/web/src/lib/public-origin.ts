/** True for an https URL on a host strangers can reach (not localhost, loopback or 0.0.0.0). */
export function isPublicHttpsUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" && !/(^|\.)localhost$|^127\.|^0\.0\.0\.0$|^\[::1?\]$/.test(hostname);
  } catch {
    return false;
  }
}

/**
 * The origin to publish in metadata (absolute OG URLs), or null when the configured URL is not
 * public. A build without BETTER_AUTH_URL falls back to localhost; metadata must then omit the
 * image rather than publish a localhost address.
 */
export function publicOrigin(url: string): URL | null {
  return isPublicHttpsUrl(url) ? new URL(url) : null;
}
