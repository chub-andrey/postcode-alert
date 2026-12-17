import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Each test file creates its own database first; on a busy machine that can take
    // longer than the default 10 s.
    hookTimeout: 60_000,
  },
});
