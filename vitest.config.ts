import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "scripts/test/**/*.test.ts"],
    globalSetup: ["scripts/test/global-setup.ts"],
    testTimeout: 60_000,
    hookTimeout: 180_000,
  },
});
