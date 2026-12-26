import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Each command test drives real `git` against a temp repository, so the
    // suite is I/O bound rather than CPU bound.
    testTimeout: 120_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    // Gives every test file a throwaway HOME, so nothing reaches the real one.
    setupFiles: ['test/helpers/temp-home.ts']
  }
});
