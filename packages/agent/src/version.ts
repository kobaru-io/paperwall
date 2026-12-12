import { createRequire } from 'node:module';

// -- Public API ---

/**
 * The agent's version, read from its own package.json so the CLI, the MCP
 * server and the A2A agent card never drift from the published version.
 *
 * The path is resolved at runtime relative to this module: from src/ in
 * development and tests, and from dist/ in the built package. npm always
 * ships package.json, and the Docker image copies it next to dist/.
 */
export const VERSION: string = readPackageVersion();

// -- Internal Helpers ---

function readPackageVersion(): string {
  const loadJson = createRequire(import.meta.url);
  const pkg: unknown = loadJson('../package.json');
  if (
    typeof pkg === 'object' &&
    pkg !== null &&
    'version' in pkg &&
    typeof pkg.version === 'string' &&
    pkg.version !== ''
  ) {
    return pkg.version;
  }
  throw new Error('Could not read the version from the agent package.json');
}
