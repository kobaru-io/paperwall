/**
 * Integration Test: A2A Server
 *
 * Tests the Agent-to-Agent protocol server, started for this file on a free
 * port with its own home:
 * - Agent card discovery
 * - JSON-RPC 2.0 message/send endpoint
 * - Receipt tracking and viewing
 * - Access control with Bearer tokens
 * - Health checks
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rm } from 'fs/promises';
import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { createTestDir, createTestWallet, startAgentServer, startDemoServer } from './setup';

const AGENT_VERSION = (
  JSON.parse(
    readFileSync(new URL('../../packages/agent/package.json', import.meta.url), 'utf-8'),
  ) as { version: string }
).version;

describe('A2A Server Integration', () => {
  let testDir: string;
  let demo: Awaited<ReturnType<typeof startDemoServer>>;
  let server: Awaited<ReturnType<typeof startAgentServer>>;
  const accessKey = 'test-key-' + randomBytes(16).toString('hex');

  beforeAll(async () => {
    testDir = await createTestDir();
    demo = await startDemoServer();
    const { privateKey } = await createTestWallet();
    // With one network the price is checked first, without reading balances from the network
    server = await startAgentServer(testDir, { privateKey, accessKey, network: 'eip155:324705682' });
  });

  afterAll(async () => {
    await server?.stop();
    await demo?.stop();
    await rm(testDir, { recursive: true, force: true });
  });

  function rpc(body: unknown, key: string | null = accessKey): Promise<Response> {
    return fetch(`${server.url}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key !== null && { Authorization: `Bearer ${key}` }),
      },
      body: JSON.stringify(body),
    });
  }

  /** Ask the agent for a page and return the message it answers with. */
  async function askFor(url: string, maxPrice: string) {
    const response = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'message/send',
      params: {
        message: {
          kind: 'message',
          messageId: 'test-' + randomBytes(8).toString('hex'),
          role: 'user',
          parts: [{ kind: 'data', data: { url, maxPrice } }],
        },
      },
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ jsonrpc: '2.0', id: 1, result: { status: { state: 'completed' } } });
    return body.result.status.message;
  }

  async function receipts(query = ''): Promise<string> {
    const response = await fetch(`${server.url}/receipts${query}`, {
      headers: { Authorization: `Bearer ${accessKey}` },
    });
    expect(response.status).toBe(200);
    return response.text();
  }

  it('exposes agent card at /.well-known/agent-card.json (public endpoint)', async () => {
    const response = await fetch(`${server.url}/.well-known/agent-card.json`);

    expect(response.status).toBe(200);

    const card = await response.json();

    expect(card).toMatchObject({
      protocol: 'A2A',
      protocolVersion: '0.3.0',
      name: 'Paperwall Agent',
      version: AGENT_VERSION,
      description: expect.stringContaining('x402'),
      capabilities: expect.objectContaining({
        stateTransitionHistory: true,
      }),
    });

    // Should have RPC URL
    expect(card.url).toBeDefined();
    expect(card.url).toContain('/rpc');
  });

  it('health check endpoint returns ok', async () => {
    const response = await fetch(`${server.url}/health`);

    expect(response.status).toBe(200);

    const health = await response.json();
    expect(health).toEqual({ status: 'ok' });
  });

  it.each([['no key', null], ['a wrong key', 'wrong-key-12345']])('RPC endpoint rejects %s', async (_name, key) => {
    const response = await rpc({ jsonrpc: '2.0', id: 1, method: 'message/send', params: {} }, key);

    expect(response.status).toBe(401);
  });

  it('fetches a free page and records its receipt', async () => {
    const url = `${demo.url}/index.html`;

    const message = await askFor(url, '0.10');

    expect(message.role).toBe('agent');
    expect(message.parts[0].data).toMatchObject({
      ok: true,
      content: expect.stringContaining('<!DOCTYPE html>'),
      payment: null,
      receipt: { ap2Stage: 'intent', url },
    });
    expect(await receipts('?stage=intent')).toContain(url);
  });

  it('declines a price above maxPrice and records its receipt', async () => {
    const url = `${demo.url}/articles/article-1.html`;

    const message = await askFor(url, '0.001');

    expect(message.parts[0].data).toMatchObject({
      ok: false,
      error: 'max_price_exceeded',
      receipt: { ap2Stage: 'declined' },
    });
    expect(await receipts('?stage=declined')).toContain(url);
    expect(await receipts('?stage=settled')).not.toContain(url);
    expect(await receipts('?from=2020-01-01&to=2099-12-31')).toContain(url);
    expect(await receipts('?from=2020-01-01&to=2020-12-31')).not.toContain(url);
    expect(await receipts('?from=2099-01-01')).not.toContain(url);
  });

  it('receipts endpoint requires authentication', async () => {
    const response = await fetch(`${server.url}/receipts`);

    expect(response.status).toBe(401);
  });

  it('receipts endpoint returns HTML with security headers', async () => {
    const response = await fetch(`${server.url}/receipts`, {
      headers: { Authorization: `Bearer ${accessKey}` },
    });

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('Receipt');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('rejects requests with invalid JSON-RPC format', async () => {
    const response = await rpc({ foo: 'bar' }); // Missing required fields

    expect(response.status).toBe(200);
    expect((await response.json()).error).toMatchObject({ code: -32600 });
  });
});
