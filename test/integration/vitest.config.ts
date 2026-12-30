import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'integration',
    globals: true,
    environment: 'node',
    globalSetup: ['../temp-home-root.ts'],
    setupFiles: ['../temp-home.ts'],
    testTimeout: 60000, // 60 seconds for integration tests (CLI operations can be slow)
    hookTimeout: 30000,
    teardownTimeout: 10000,
    isolate: true,
    pool: 'forks',
    // Run one test file at a time: the demo server takes the first free port
    // from 8080, and two files looking for it together could pick the same one.
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      // Source lives outside this workspace's root, so paths are relative to
      // test/integration and allowExternal is required for them to be collected.
      allowExternal: true,
      include: ['../../packages/*/src/**/*.ts'],
      exclude: [
        '../../packages/*/src/**/*.test.ts',
        '../../packages/*/src/**/__tests__/**',
        '../../packages/*/dist/**',
        '**/*.d.ts',
        '**/node_modules/**',
      ],
    },
  },
});
