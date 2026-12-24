import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';

// Runs scripts/publish-chrome.sh against a local stand-in for the Chrome Web
// Store API.

const script = path.resolve(__dirname, '../scripts/publish-chrome.sh');
const hasTools = ['bash', 'curl', 'jq'].every(
  (tool) => spawnSync(tool, ['--version']).status === 0,
);

interface Reply {
  readonly status?: number;
  readonly body: unknown;
}

function revision(state: string, version: string): unknown {
  return { state, distributionChannels: [{ deployPercentage: 100, crxVersion: version }] };
}

describe.skipIf(!hasTools)('publish-chrome.sh', () => {
  let server: http.Server;
  let tmpDir: string;
  let requests: Array<{ call: string; auth: string | undefined; body: string }>;
  let replies: Record<string, Reply[]>;

  beforeEach(async () => {
    requests = [];
    replies = {};
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-chrome-'));
    fs.writeFileSync(path.join(tmpDir, 'ext.zip'), 'zip-bytes');
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const call = `${req.method} ${req.url}`;
        requests.push({ call, auth: req.headers.authorization, body });
        const queue = replies[call.split(':').pop() ?? ''] ?? [];
        const reply = queue.length > 1 ? queue.shift() : queue[0];
        res.statusCode = reply ? reply.status ?? 200 : 500;
        res.end(JSON.stringify(reply?.body ?? {}));
      });
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  });

  afterEach(async () => {
    await new Promise((resolve) => { server.close(resolve); });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function run(): Promise<{ code: number; output: string }> {
    const { port } = server.address() as AddressInfo;
    const env = {
      ...process.env,
      CWS_API_URL: `http://127.0.0.1:${port}`,
      CWS_ACCESS_TOKEN: 'token-1',
      CWS_PUBLISHER_ID: 'pub',
      CWS_ITEM_ID: 'item',
      CWS_POLL_SECONDS: '0',
    };
    return new Promise((resolve) => {
      execFile('bash', [script, path.join(tmpDir, 'ext.zip'), '0.5.0'], { env }, (error, stdout, stderr) => {
        resolve({ code: error ? Number(error.code) : 0, output: stdout + stderr });
      });
    });
  }

  function calls(): string[] {
    return requests.map((r) => r.call);
  }

  it('uploads the zip and submits it for review', async () => {
    replies['fetchStatus'] = [{ body: { publishedItemRevisionStatus: revision('PUBLISHED', '0.4.0') } }];
    replies['upload'] = [{ body: { uploadState: 'SUCCEEDED', crxVersion: '0.5.0' } }];
    replies['publish'] = [{ body: { state: 'PENDING_REVIEW' } }];

    const { code, output } = await run();

    expect(output).toContain('Submitted version 0.5.0');
    expect(code).toBe(0);
    expect(calls()).toEqual([
      'GET /v2/publishers/pub/items/item:fetchStatus',
      'POST /upload/v2/publishers/pub/items/item:upload',
      'POST /v2/publishers/pub/items/item:publish',
    ]);
    expect(requests.every((r) => r.auth === 'Bearer token-1')).toBe(true);
    expect(requests[1]?.body).toBe('zip-bytes');
    expect(output).not.toContain('token-1');
  });

  it('waits for an asynchronous upload before publishing', async () => {
    replies['fetchStatus'] = [
      { body: {} },
      { body: { lastAsyncUploadState: 'IN_PROGRESS' } },
      { body: { lastAsyncUploadState: 'SUCCEEDED' } },
    ];
    replies['upload'] = [{ body: { uploadState: 'IN_PROGRESS' } }];
    replies['publish'] = [{ body: { state: 'PENDING_REVIEW' } }];

    const { code } = await run();

    expect(code).toBe(0);
    expect(calls().filter((c) => c.endsWith(':fetchStatus'))).toHaveLength(3);
    expect(calls().at(-1)).toMatch(/:publish$/);
  });

  it.each([
    ['published', { publishedItemRevisionStatus: revision('PUBLISHED', '0.5.0') }],
    ['in review', { submittedItemRevisionStatus: revision('PENDING_REVIEW', '0.5.0') }],
  ])('does nothing when the version is already %s', async (_state, body) => {
    replies['fetchStatus'] = [{ body }];

    const { code } = await run();

    expect(code).toBe(0);
    expect(calls()).toHaveLength(1);
  });

  it('stops when another version is in review', async () => {
    replies['fetchStatus'] = [{ body: { submittedItemRevisionStatus: revision('PENDING_REVIEW', '0.4.0') } }];

    const { code, output } = await run();

    expect(code).toBe(1);
    expect(output).toContain('Another version is waiting');
    expect(calls()).toHaveLength(1);
  });

  it('submits again after a rejected version', async () => {
    replies['fetchStatus'] = [{ body: { submittedItemRevisionStatus: revision('REJECTED', '0.5.0') } }];
    replies['upload'] = [{ body: { uploadState: 'SUCCEEDED' } }];
    replies['publish'] = [{ body: { state: 'PENDING_REVIEW' } }];

    expect((await run()).code).toBe(0);
    expect(calls()).toHaveLength(3);
  });

  it('does not publish when the upload fails', async () => {
    replies['fetchStatus'] = [{ body: {} }];
    replies['upload'] = [{ body: { uploadState: 'FAILED' } }];

    const { code, output } = await run();

    expect(code).toBe(1);
    expect(output).toContain('FAILED');
    expect(calls().some((c) => c.endsWith(':publish'))).toBe(false);
  });

  it.each(['fetchStatus', 'upload', 'publish'])('fails and shows the response when %s returns an HTTP error', async (step) => {
    replies['fetchStatus'] = [{ body: {} }];
    replies['upload'] = [{ body: { uploadState: 'SUCCEEDED' } }];
    replies['publish'] = [{ body: { state: 'PENDING_REVIEW' } }];
    replies[step] = [{ status: 403, body: { error: { message: 'not allowed' } } }];

    const { code, output } = await run();

    expect(code).not.toBe(0);
    expect(output).toContain('HTTP 403');
    expect(output).toContain('not allowed');
    expect(calls().at(-1)?.endsWith(`:${step}`)).toBe(true);
  });
});
