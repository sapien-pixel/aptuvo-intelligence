import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("../../apps/web/src", import.meta.url)) },
  },
  test: {
    environment: "node",
    env: { DEMO_LATENCY: "0" },
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globalSetup: ["./vitest.global-setup.ts"],
  },
});
