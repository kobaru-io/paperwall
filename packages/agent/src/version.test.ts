import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { VERSION } from './version.js';
import { buildProgram } from './cli.js';
import { createMcpServer } from './mcp/index.js';
import { buildAgentCard, buildLegacyAgentCard } from './server/agent-card.js';

const PACKAGE_VERSION = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8')) as { version: string }
).version;

describe('VERSION', () => {
  it('matches the agent package.json', () => {
    expect(VERSION).toBe(PACKAGE_VERSION);
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('is what `paperwall --version` prints', () => {
    expect(buildProgram().version()).toBe(PACKAGE_VERSION);
  });

  it('is announced by the MCP server', () => {
    const server = createMcpServer();
    expect(server.server['_serverInfo']).toMatchObject({ name: 'paperwall', version: PACKAGE_VERSION });
  });

  it('is the A2A agent card version', () => {
    const card = buildAgentCard({ url: 'http://localhost:4000', networks: ['eip155:324705682'] });
    expect(card.version).toBe(PACKAGE_VERSION);
    const legacy = buildLegacyAgentCard({ url: 'http://localhost:4000', networks: ['eip155:324705682'] });
    expect(legacy.version).toBe(PACKAGE_VERSION);
  });
});
