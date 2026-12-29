import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

// Spawns the real CLI entry point through tsx, so no build is needed.

// -- Fixtures ---

const CLI_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli.ts');
const PACKAGE_DIR = path.dirname(path.dirname(CLI_PATH));
const WATCHDOG_MS = 15_000;
const NETWORK = 'eip155:324705682';
const ASSET = '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD';
/** Well-known Hardhat test key. */
const TEST_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

const META_TAG = `<meta name="x402-payment-required" content="${Buffer.from(JSON.stringify({
  x402Version: 2,
  mode: 'client',
  facilitatorUrl: 'https://site.example',
  accepts: [{ scheme: 'exact', network: NETWORK, amount: '10000', asset: ASSET, payTo: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' }],
})).toString('base64')}">`;

/** Loaded before the CLI: a fake site whose settlement ends only after SIGTERM. */
const FAKE_SITE = `
  const terminated = new Promise((resolve) => process.once('SIGTERM', () => setTimeout(resolve, 200)));
  globalThis.fetch = async (input) => {
    switch (String(input)) {
      case 'https://site.example/article':
        return new Response(${JSON.stringify(META_TAG)}, { headers: { 'Content-Type': 'text/html' } });
      case 'https://site.example/supported':
        return Response.json({ kinds: [{ scheme: 'exact', network: '${NETWORK}', extra: { name: 'USDC', version: '2', asset: '${ASSET}' } }] });
      case 'https://site.example/settle':
        await terminated;
        return Response.json({ success: true, transaction: '0xtx', network: '${NETWORK}' });
      default:
        throw new Error('Unexpected request: ' + input);
    }
  };
`;

// -- Tests ---

describe('paperwall serve', () => {
  it('records a payment still being settled before it stops', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-serve-shutdown-'));
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, PAPERWALL_PRIVATE_KEY: TEST_PRIVATE_KEY };
    delete env['PAPERWALL_OPTIMISTIC'];
    delete env['PAPERWALL_ACCESS_KEYS'];

    const child = spawn(process.execPath, [
      '--import', 'tsx',
      '--import', `data:text/javascript,${encodeURIComponent(FAKE_SITE)}`,
      CLI_PATH, 'serve', '--port', '0', '--host', '127.0.0.1', '--network', NETWORK,
    ], { cwd: PACKAGE_DIR, env, stdio: ['ignore', 'ignore', 'pipe'] });
    const watchdog = setTimeout(() => child.kill('SIGKILL'), WATCHDOG_MS);
    const closed = new Promise<number | null>((resolve) => child.on('close', resolve));

    try {
      let stderr = '';
      const url = await new Promise<string>((resolve, reject) => {
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString();
          const started = /URL: (\S+)[\s\S]*Access control/.exec(stderr);
          if (started?.[1]) resolve(started[1]);
        });
        void closed.then(() => reject(new Error(`Server did not start; stderr:\n${stderr}`)));
      });

      const response = await fetch(`${url}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'message/send',
          params: {
            message: {
              kind: 'message',
              messageId: 'm-1',
              role: 'user',
              parts: [{ kind: 'data', data: { url: 'https://site.example/article', maxPrice: '0.05' } }],
            },
          },
        }),
      });
      expect(await response.text(), stderr).toContain('Successfully fetched');

      child.kill('SIGTERM');

      expect(await closed, stderr).toBe(0);
      const history = path.join(home, '.paperwall', 'history.jsonl');
      expect(fs.existsSync(history), stderr).toBe(true);
      expect(JSON.parse(fs.readFileSync(history, 'utf-8'))).toMatchObject({ amount: '10000', txHash: '0xtx', status: 'confirmed' });
    } finally {
      clearTimeout(watchdog);
      child.kill('SIGKILL');
      await closed;
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, WATCHDOG_MS + 5_000);
});
