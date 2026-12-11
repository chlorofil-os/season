import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // One server process and one database per file; files run one at a time.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
