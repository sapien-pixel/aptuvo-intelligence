import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    globalSetup: ["./vitest.global-setup.ts"],
    // Analytics tests run real ClickHouse queries; each costs ~0.3-0.5 s of server CPU, mostly
    // planning SESSIONS_CTE inlined several times. Under a parallel `pnpm test` (all packages'
    // workers plus ClickHouse on the same cores) a query was seen to take 2-5 s, so a test with
    // two or three queries can pass the 5 s default though nothing is wrong.
    testTimeout: 20_000,
  },
});
