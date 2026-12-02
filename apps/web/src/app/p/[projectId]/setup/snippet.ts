import { BRAND } from "@tributary/schema";
import { isPublicHttpsUrl } from "@/lib/public-origin";

/** The environment variable the snippet reads the project key from. */
export const KEY_ENV = `${BRAND.name.toUpperCase()}_KEY`;

export const SDK_NOTE = "The SDK isn't on npm yet.";

const ENDPOINT_PLACEHOLDER = `https://your-${BRAND.name.toLowerCase()}-endpoint`;

/** `url` if it can be shown to strangers, else a placeholder: a build without BETTER_AUTH_URL falls back to localhost. */
export function publicEndpoint(url: string): string {
  return isPublicHttpsUrl(url) ? url : ENDPOINT_PLACEHOLDER;
}

/**
 * The SDK wiring example. `installCommand` puts the install line first: never for strangers while the
 * package name is unclaimed on npm, as anyone could register it.
 */
export function installSnippet({ endpoint, installCommand }: { endpoint: string; installCommand: boolean }): string {
  return `${installCommand ? "pnpm add @tributary/sdk\n\n" : ""}import { track } from "@tributary/sdk";

// Call track() before server.connect(): it wraps the transport you connect.
const tracker = track(server, { projectKey: process.env.${KEY_ENV}!, endpoint: ${JSON.stringify(endpoint)}, injectIntentParam: true });
await server.connect(transport);`;
}
