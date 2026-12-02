import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// Reuse the web app's migration setup; its migrations folder is relative to apps/web.
export default async function setup() {
  const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../apps/web");
  const prev = process.cwd();
  process.chdir(webDir);
  try {
    const { default: webSetup } = await import("../../apps/web/vitest.global-setup");
    await webSetup();
  } finally {
    process.chdir(prev);
  }
}
