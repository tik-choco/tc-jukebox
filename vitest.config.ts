import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.{ts,mjs}"], environment: "node",
    // Bound concurrent extension startup and module transforms on shared runners.
    maxWorkers: 4,
    // background のテストは拡張機能全体を起動するため、全件を並行実行して負荷が高いと 5 秒を超えることがある
    testTimeout: 15_000,
    server: { deps: { inline: ["@tik-choco/mistseed", "@tik-choco/mistai"] } },
  },
});
