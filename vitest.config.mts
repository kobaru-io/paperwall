import { defineConfig } from 'vitest/config';

// Only for `npx vitest run <file>` from the repo root, which does not load the
// config of the package.
export default defineConfig({
  test: { globalSetup: ['test/temp-home-root.ts'], setupFiles: ['test/temp-home.ts'] },
});
