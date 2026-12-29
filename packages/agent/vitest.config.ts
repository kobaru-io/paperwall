import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['../../test/temp-home-root.ts'],
    setupFiles: ['../../test/temp-home.ts'],
    coverage: {
      exclude: [
        'src/server/types.ts',
        'dist/**',
        'tsup.config.ts',
        'vitest.config.ts',
      ],
    },
  },
});
