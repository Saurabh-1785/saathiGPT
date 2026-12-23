import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // PGlite needs a few seconds to start and migrate once per file.
    hookTimeout: 60_000,
    env: {
      LLM_MODEL: 'fake',
      TZ: 'UTC',
    },
  },
});
