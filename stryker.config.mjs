// Mutation testing: small changes to the core code that the tests should catch.
// Run on core files only (slow: the related tests run once per change), e.g.
//   npx stryker run --mutate src/notify/flood.ts
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: "vitest",
  checkers: ["typescript"],
  tsconfigFile: "tsconfig.test.json",
  mutate: [
    "src/time.ts",
    "src/postcode.ts",
    "src/flood-relevance.ts",
    "src/subscriptions.ts",
    "src/notify/*.ts",
    "src/ingest/sync-events.ts",
    "src/ingest/feed-health.ts",
  ],
  // Only the source and the tests: not the local, untracked files.
  ignorePatterns: [".design-review", "reports", "coverage"],
  coverageAnalysis: "perTest",
  concurrency: 4,
  timeoutMS: 30000,
  reporters: ["clear-text", "html", "json"],
  htmlReporter: { fileName: "reports/mutation/index.html" },
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  incremental: true,
  incrementalFile: "reports/stryker-incremental.json",
  thresholds: { high: 80, low: 60, break: null },
};
