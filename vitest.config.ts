import { defineConfig } from 'vitest/config';

// Only for `npx vitest run <file>` from the repo root, which does not load the
// config of the package.
export default defineConfig({
  test: { setupFiles: ['test/temp-home.ts'] },
});
