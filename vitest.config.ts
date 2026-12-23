import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    env: {
      LLM_MODEL: 'fake',
      TZ: 'UTC',
    },
  },
});
