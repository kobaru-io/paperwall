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

// NUL, line breaks and a non-UTF-8 byte: a text upload would change them.
const zipBytes = Buffer.from([0x50, 0x4b, 0x00, 0x0d, 0x0a, 0xff]);

interface Reply {
  readonly status?: number;
  readonly body?: unknown;
  // Sent as is, instead of `body`.
  readonly raw?: string;
  // Announces a longer body and drops the connection.
  readonly cut?: boolean;
}

interface Call {
  readonly call: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: Buffer;
}

function revision(state: string, version: string): unknown {
  return { state, distributionChannels: [{ deployPercentage: 100, crxVersion: version }] };
}

describe.skipIf(!hasTools)('publish-chrome.sh', () => {
  let server: http.Server;
  let tmpDir: string;
  let requests: Call[];
  let replies: Record<string, Reply[]>;

  beforeEach(async () => {
    requests = [];
    replies = {};
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-chrome-'));
    fs.writeFileSync(path.join(tmpDir, 'ext.zip'), zipBytes);
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => { chunks.push(chunk); });
      req.on('end', () => {
        const call = `${req.method} ${req.url}`;
        requests.push({ call, headers: req.headers, body: Buffer.concat(chunks) });
        const queue = replies[call.split(':').pop() ?? ''] ?? [];
        const reply = queue.length > 1 ? queue.shift() : queue[0];
        res.statusCode = reply ? reply.status ?? 200 : 500;
        const text = reply?.raw ?? JSON.stringify(reply?.body ?? {});
        if (reply?.cut) {
          res.setHeader('Content-Length', text.length + 100);
          res.write(text, () => { res.destroy(); });
          return;
        }
        res.end(text);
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
      NO_PROXY: '127.0.0.1',
    };
    return new Promise((resolve) => {
      execFile('bash', [script, path.join(tmpDir, 'ext.zip'), '0.5.0'], { env }, (error, stdout, stderr) => {
        // `code` is null when a signal ended the script: that is a failure too.
        const code = typeof error?.code === 'number' ? error.code : 1;
        resolve({ code: error ? code : 0, output: stdout + stderr });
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
    expect(requests.every((r) => r.headers.authorization === 'Bearer token-1')).toBe(true);
    expect(requests[1]?.headers['content-type']).toBe('application/zip');
    expect(requests[1]?.body.equals(zipBytes)).toBe(true);
    expect(JSON.parse(String(requests[2]?.body))).toEqual({ publishType: 'DEFAULT_PUBLISH' });
    expect(output).not.toContain('token-1');
  });

  it.each(['IN_PROGRESS', 'UPLOAD_IN_PROGRESS'])('waits for an asynchronous upload (%s) before publishing', async (uploadState) => {
    replies['fetchStatus'] = [
      { body: {} },
      { body: { lastAsyncUploadState: 'IN_PROGRESS' } },
      { body: { lastAsyncUploadState: 'SUCCEEDED' } },
    ];
    replies['upload'] = [{ body: { uploadState } }];
    replies['publish'] = [{ body: { state: 'PENDING_REVIEW' } }];

    const { code } = await run();

    expect(code).toBe(0);
    expect(calls().filter((c) => c.endsWith(':fetchStatus'))).toHaveLength(3);
    expect(calls().at(-1)).toMatch(/:publish$/);
  });

  it.each([
    ['published', { publishedItemRevisionStatus: revision('PUBLISHED', '0.5.0') }],
    ['in review', { submittedItemRevisionStatus: revision('PENDING_REVIEW', '0.5.0') }],
    ['staged', { submittedItemRevisionStatus: revision('STAGED', '0.5.0') }],
  ])('does nothing when the version is already %s', async (_state, body) => {
    replies['fetchStatus'] = [{ body }];

    const { code } = await run();

    expect(code).toBe(0);
    expect(calls()).toHaveLength(1);
  });

  it.each(['PENDING_REVIEW', 'STAGED'])('stops when another version is waiting (%s)', async (state) => {
    replies['fetchStatus'] = [{ body: { submittedItemRevisionStatus: revision(state, '0.4.0') } }];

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

  it.each([{ uploadState: 'FAILED' }, {}])('does not publish when the upload answers %j', async (body) => {
    replies['fetchStatus'] = [{ body: {} }];
    replies['upload'] = [{ body }];

    const { code, output } = await run();

    expect(code).toBe(1);
    expect(output).toContain('Upload did not succeed');
    expect(calls().some((c) => c.endsWith(':publish'))).toBe(false);
  });

  it.each([{ state: 'REJECTED' }, {}])('fails when publish answers %j', async (body) => {
    replies['fetchStatus'] = [{ body: {} }];
    replies['upload'] = [{ body: { uploadState: 'SUCCEEDED' } }];
    replies['publish'] = [{ body }];

    const { code, output } = await run();

    expect(code).toBe(1);
    expect(output).toContain('Unexpected state after publish');
  });

  it.each([
    ['is empty', { raw: '' }],
    ['is cut short', { raw: '{}', cut: true }],
  ])('does not upload when the status response %s', async (_case, reply) => {
    replies['fetchStatus'] = [reply];

    expect((await run()).code).not.toBe(0);
    expect(calls()).toHaveLength(1);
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
