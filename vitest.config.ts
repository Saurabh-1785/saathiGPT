import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // PGlite needs a few seconds to start and migrate once per file.
    hookTimeout: 60_000,
    // A test file with PGlite uses about 1 GB. With more workers, a 4 GB laptop ran out of
    // memory and a worker was killed (SIGKILL).
    maxWorkers: 2,
    env: {
      LLM_MODEL: 'fake',
      TZ: 'UTC',
    },
  },
});
