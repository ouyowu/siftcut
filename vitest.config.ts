import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "scripts/test/**/*.test.ts"],
    globalSetup: ["scripts/test/global-setup.ts"],
    // Never write into the DaVinci Resolve folders of the computer the tests run on.
    env: { SIFTCUT_RESOLVE: "off" },
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
