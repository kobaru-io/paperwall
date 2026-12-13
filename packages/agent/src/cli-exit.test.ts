import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';

/**
 * Process-level tests for `paperwall fetch` early-error paths.
 *
 * These spawn the real CLI entry point (through tsx, so no build is needed)
 * and assert that the process exits on its own, promptly, with the right
 * exit code and a single JSON line on stdout. A leaked timer or handle makes
 * the child outlive the watchdog and fails the test instead of hanging CI.
 */

// -- Types ---

interface CliRun {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly killedByWatchdog: boolean;
}

// -- Fixtures ---

const CLI_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli.ts');
const PACKAGE_DIR = path.dirname(path.dirname(CLI_PATH));

/** The child gets a long request timeout so a leaked timer would be obvious. */
const REQUEST_TIMEOUT_MS = '60000';
/** Kill the child if it is still alive after this long. */
const WATCHDOG_MS = 15_000;
/** Exiting promptly: generous for tsx startup on a slow CI box, far below REQUEST_TIMEOUT_MS. */
const PROMPT_EXIT_MS = 10_000;

const META_PAYLOAD = {
  x402Version: 2,
  mode: 'client',
  facilitatorUrl: 'https://gateway.kobaru.io',
  accepts: [
    {
      scheme: 'exact',
      network: 'eip155:324705682',
      amount: '10000',
      asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
      payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    },
  ],
};

const PAID_HTML = `<html><head><meta name="x402-payment-required" content="${Buffer.from(
  JSON.stringify(META_PAYLOAD),
).toString('base64')}"></head><body>paid</body></html>`;

// -- Internal Helpers ---

function runCli(args: readonly string[], home: string): Promise<CliRun> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
    delete env['PAPERWALL_PRIVATE_KEY'];
    delete env['PAPERWALL_WALLET_KEY'];
    delete env['PAPERWALL_OPTIMISTIC'];

    const start = Date.now();
    const child = spawn(process.execPath, ['--import', 'tsx', CLI_PATH, ...args], {
      cwd: PACKAGE_DIR,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let killedByWatchdog = false;
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });

    const watchdog = setTimeout(() => {
      killedByWatchdog = true;
      child.kill('SIGKILL');
    }, WATCHDOG_MS);

    child.on('error', (error) => {
      clearTimeout(watchdog);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(watchdog);
      resolve({ code, stdout, stderr, durationMs: Date.now() - start, killedByWatchdog });
    });
  });
}

function parseSingleJsonLine(stdout: string): Record<string, unknown> {
  const lines = stdout.trim().split('\n');
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] as string) as Record<string, unknown>;
}

// -- Tests ---

describe('paperwall fetch exits promptly on early errors', () => {
  let home: string;
  let server: http.Server;
  let baseUrl: string;
  let refusedUrl: string;

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-cli-exit-'));

    server = http.createServer((req, res) => {
      if (req.url === '/402') {
        res.writeHead(402, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(PAID_HTML);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // A port that was just released: connections to it are refused
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    refusedUrl = `http://127.0.0.1:${(closed.address() as AddressInfo).port}/`;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(home, { recursive: true, force: true });
  });

  it.each([
    ['invalid URL', () => ['not-a-url'], 1, 'invalid_url'],
    ['unsupported scheme', () => ['ftp://example.com'], 1, 'invalid_url'],
    ['connection refused', () => [refusedUrl], 1, 'network_error'],
    ['budget declined', () => [`${baseUrl}/paid`, '--network', 'eip155:324705682'], 2, 'budget_exceeded'],
    ['no wallet (HTTP 402)', () => [`${baseUrl}/402`], 3, 'no_wallet'],
    ['invalid --max-price', () => [`${baseUrl}/paid`, '--max-price', 'abc'], 1, 'invalid_max_price'],
  ] as const)(
    '%s',
    async (_label, buildArgs, expectedCode, expectedError) => {
      const run = await runCli(['fetch', ...buildArgs(), '--timeout', REQUEST_TIMEOUT_MS], home);

      expect(run.killedByWatchdog, `CLI did not exit; stderr:\n${run.stderr}`).toBe(false);
      expect(run.durationMs).toBeLessThan(PROMPT_EXIT_MS);
      expect(run.code).toBe(expectedCode);
      const output = parseSingleJsonLine(run.stdout);
      expect(output['ok']).toBe(false);
      expect(output['error']).toBe(expectedError);
    },
    WATCHDOG_MS + 5_000,
  );

  it('invalid --timeout -> invalid_args, exit 1', async () => {
    const run = await runCli(['fetch', `${baseUrl}/paid`, '--timeout', 'abc'], home);

    expect(run.killedByWatchdog, `CLI did not exit; stderr:\n${run.stderr}`).toBe(false);
    expect(run.code).toBe(1);
    const output = parseSingleJsonLine(run.stdout);
    expect(output['error']).toBe('invalid_args');
  }, WATCHDOG_MS + 5_000);

  it('malformed stored budget -> invalid_budget, exit 2 (not retryable, not "no wallet")', async () => {
    const badHome = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-cli-exit-budget-'));
    try {
      fs.mkdirSync(path.join(badHome, '.paperwall'), { mode: 0o700 });
      fs.writeFileSync(path.join(badHome, '.paperwall', 'budget.json'), JSON.stringify({ perRequestMax: '0x10' }));

      const run = await runCli(
        ['fetch', `${baseUrl}/paid`, '--network', 'eip155:324705682', '--max-price', '0.05', '--timeout', REQUEST_TIMEOUT_MS],
        badHome,
      );

      expect(run.killedByWatchdog, `CLI did not exit; stderr:\n${run.stderr}`).toBe(false);
      expect(run.code).toBe(2);
      const output = parseSingleJsonLine(run.stdout);
      expect(output['error']).toBe('invalid_budget');
      expect(output['invalidKeys']).toEqual(['perRequestMax']);
      expect(String(output['message'])).toContain('perRequestMax="0x10"');
    } finally {
      fs.rmSync(badHome, { recursive: true, force: true });
    }
  }, WATCHDOG_MS + 5_000);
});
