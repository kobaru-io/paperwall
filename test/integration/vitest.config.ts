import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'integration',
    globals: true,
    environment: 'node',
    setupFiles: ['../temp-home.ts'],
    testTimeout: 60000, // 60 seconds for integration tests (CLI operations can be slow)
    hookTimeout: 30000,
    teardownTimeout: 10000,
    isolate: true,
    pool: 'forks',
    // Run one test file at a time: 05 starts servers on ports probed upward from
    // 8080 (demo) and 4000 (A2A), and 02/03 probe those fixed ports, so files
    // must not overlap.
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
