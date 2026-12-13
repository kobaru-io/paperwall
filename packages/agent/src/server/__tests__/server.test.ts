import { describe, it, expect, afterEach } from 'vitest';
import type { Server } from 'node:http';
import { createServer } from '../index.js';
import { PaperwallExecutor } from '../executor.js';

describe('createServer', () => {
  let httpServer: Server | null = null;

  afterEach(async () => {
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
      httpServer = null;
    }
  });

  it('starts and exposes health endpoint', async () => {
    const executor = new PaperwallExecutor({ authTtl: 300 });
    const instance = await createServer({
      port: 0, // random port
      host: '127.0.0.1',
      networks: ['eip155:324705682'],
      executor,
    });
    httpServer = instance.httpServer;

    const res = await fetch(`${instance.url}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe('ok');
  });

  it('serves agent card at well-known path', async () => {
    const executor = new PaperwallExecutor({ authTtl: 300 });
    const instance = await createServer({
      port: 0,
      host: '127.0.0.1',
      networks: ['eip155:324705682'],
      executor,
    });
    httpServer = instance.httpServer;

    const res = await fetch(
      `${instance.url}/.well-known/agent-card.json`,
    );
    expect(res.status).toBe(200);
    const card = (await res.json()) as Record<string, unknown>;
    expect(card['name']).toBe('Paperwall Agent');
    expect(card['protocolVersion']).toBe('0.3.0');
    expect(card['skills']).toHaveLength(1);
  });

  it('serves receipt viewer page', async () => {
    const executor = new PaperwallExecutor({ authTtl: 300 });
    const instance = await createServer({
      port: 0,
      host: '127.0.0.1',
      networks: ['eip155:324705682'],
      executor,
    });
    httpServer = instance.httpServer;

    const res = await fetch(`${instance.url}/receipts`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const html = await res.text();
    expect(html).toContain('Paperwall');
  });

  it('rejects unauthenticated requests when access keys are configured', async () => {
    const executor = new PaperwallExecutor({ authTtl: 300 });
    const instance = await createServer({
      port: 0,
      host: '127.0.0.1',
      networks: ['eip155:324705682'],
      accessKeys: ['secret-key-1'],
      executor,
    });
    httpServer = instance.httpServer;

    // No auth header -> 401
    const noAuth = await fetch(`${instance.url}/receipts`);
    expect(noAuth.status).toBe(401);

    // Wrong key -> 401
    const wrongKey = await fetch(`${instance.url}/receipts`, {
      headers: { Authorization: 'Bearer wrong-key' },
    });
    expect(wrongKey.status).toBe(401);

    // Correct key -> 200
    const validKey = await fetch(`${instance.url}/receipts`, {
      headers: { Authorization: 'Bearer secret-key-1' },
    });
    expect(validKey.status).toBe(200);
  });

  it('allows agent card discovery without authentication', async () => {
    const executor = new PaperwallExecutor({ authTtl: 300 });
    const instance = await createServer({
      port: 0,
      host: '127.0.0.1',
      networks: ['eip155:324705682'],
      accessKeys: ['secret-key-1'],
      executor,
    });
    httpServer = instance.httpServer;

    // Agent card should be public even with access keys
    const res = await fetch(
      `${instance.url}/.well-known/agent-card.json`,
    );
    expect(res.status).toBe(200);
  });

  // -- A2A wire compatibility ---
  // A2A v0.3 clients (no A2A-Version header) must keep getting the v0.3
  // card and v0.3 JSON-RPC shapes; v1.0 clients get the v1.0 protocol.

  async function startWithKey(): Promise<string> {
    const instance = await createServer({
      port: 0,
      host: '127.0.0.1',
      networks: ['eip155:324705682'],
      accessKeys: ['secret-key-1'],
      executor: new PaperwallExecutor({ authTtl: 300 }),
    });
    httpServer = instance.httpServer;
    return instance.url;
  }

  async function rpc(
    url: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<Record<string, unknown>> {
    const res = await fetch(`${url}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-key-1',
        ...headers,
      },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as Record<string, unknown>;
  }

  it('serves the v0.3 card to clients without A2A-Version', async () => {
    const url = await startWithKey();

    const res = await fetch(`${url}/.well-known/agent-card.json`);
    const card = (await res.json()) as Record<string, unknown>;

    expect(card['protocol']).toBe('A2A');
    expect(card['protocolVersion']).toBe('0.3.0');
    expect(card['url']).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/rpc$/);
    expect(card['capabilities']).toEqual({
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: true,
    });
    expect(card).not.toHaveProperty('supportedInterfaces');
  });

  it('serves the v1.0 card to clients sending A2A-Version: 1.0', async () => {
    const url = await startWithKey();

    const res = await fetch(`${url}/.well-known/agent-card.json`, {
      headers: { 'A2A-Version': '1.0' },
    });
    const card = (await res.json()) as Record<string, unknown>;

    expect(card).not.toHaveProperty('url');
    expect(card['supportedInterfaces']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ protocolBinding: 'JSONRPC', protocolVersion: '1.0' }),
        expect.objectContaining({ protocolBinding: 'JSONRPC', protocolVersion: '0.3' }),
      ]),
    );
  });

  it('answers v0.3 message/send with v0.3 shapes', async () => {
    const url = await startWithKey();

    const body = await rpc(url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'message/send',
      params: {
        message: {
          kind: 'message',
          messageId: 'm-1',
          role: 'user',
          parts: [{ kind: 'text', text: 'hello' }],
        },
      },
    });

    expect(body['error']).toBeUndefined();
    expect(body['result']).toMatchObject({
      kind: 'task',
      status: {
        state: 'failed',
        message: {
          kind: 'message',
          role: 'agent',
          parts: [{ kind: 'text', text: 'Error: url parameter is required' }],
        },
      },
      history: [
        { kind: 'message', messageId: 'm-1', role: 'user' },
        { kind: 'message', role: 'agent' },
      ],
    });
  });

  it('answers v1.0 SendMessage with v1.0 shapes', async () => {
    const url = await startWithKey();

    const body = await rpc(
      url,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'SendMessage',
        params: {
          message: {
            messageId: 'm-1',
            role: 'ROLE_USER',
            parts: [{ text: 'hello' }],
          },
        },
      },
      { 'A2A-Version': '1.0' },
    );

    expect(body['error']).toBeUndefined();
    expect(body['result']).toMatchObject({
      task: {
        status: {
          state: 'TASK_STATE_FAILED',
          message: {
            role: 'ROLE_AGENT',
            parts: [{ text: 'Error: url parameter is required' }],
          },
        },
      },
    });
  });
});
