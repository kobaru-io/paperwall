import { expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { fetchWithPayment } from '../../payment-engine.js';

export const PAGE_URL = 'https://example.com/article';
export const FACILITATOR = 'https://gateway.kobaru.io';
const PUBLISHER_URL = 'https://example.com/pay';
export const PUBLISHER_KEY = 'kbr_pub_abc123';

export const SKALE = 'eip155:324705682';
export const BASE = 'eip155:84532';
export const USDC: Readonly<Record<string, string>> = {
  [SKALE]: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
  [BASE]: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
};
const RPC_HOSTS: Readonly<Record<string, string>> = {
  'base-sepolia-testnet.skalenodes.com': SKALE,
  'sepolia.base.org': BASE,
};

export const WALLET_A = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
export const WALLET_B = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';

// Well-known Hardhat test key
const TEST_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

interface Offer {
  readonly network: string;
  readonly payTo?: unknown;
}

interface Backend {
  offers: readonly Offer[];
  mode: 'client' | 'server';
  publisherKey: string | undefined;
  /** Wallet that /supported returns for each network, or null for a network without one. */
  wallets: Readonly<Record<string, unknown>>;
  /** Balance of the reader on each network. Undefined makes the RPC fail. */
  balances: Readonly<Record<string, number>> | undefined;
  /** Answer of /supported. Undefined answers with `wallets`. */
  supported: (() => Response) | undefined;
  settle: () => Response;
}

interface SignedPayment {
  readonly paymentPayload: {
    readonly accepted: { readonly network: string; readonly payTo: string; readonly extra: Record<string, unknown> };
    readonly payload: { readonly authorization: { readonly to: string } };
  };
  readonly paymentRequirements?: { readonly payTo: string; readonly extra: Record<string, unknown> };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** The fake page, facilitator and RPC of one test, with what was sent to them. */
interface FakeBackend {
  /** What each side answers. Reset before each test. */
  readonly backend: Backend;
  readonly requests: string[];
  readonly signed: SignedPayment[];
  readonly stderr: () => string;
  readonly pay: (options?: { network?: string; optimistic?: boolean }) => ReturnType<typeof fetchWithPayment>;
  /** Network and wallet of every payment that was signed and sent. */
  readonly paid: () => Array<[string, string]>;
  readonly history: () => Array<Record<string, unknown>>;
}

function defaultBackend(): Backend {
  return {
    offers: [{ network: SKALE }],
    mode: 'client',
    publisherKey: PUBLISHER_KEY,
    wallets: { [SKALE]: WALLET_A },
    balances: { [SKALE]: 5_000_000, [BASE]: 5_000_000 },
    supported: undefined,
    settle: () => json({ success: true, transaction: '0xsettled', network: SKALE }),
  };
}

function supportedResponse(wallets: Backend['wallets']): Response {
  return json({
    kinds: Object.entries(wallets).map(([network, payTo]) => ({
      x402Version: 2,
      scheme: 'exact',
      network,
      extra: { asset: USDC[network], decimals: 6, name: 'USDC', version: '2', ...(payTo !== null ? { payTo } : {}) },
    })),
  });
}

/** Registers the hooks that install the fake backend. Call it inside a `describe`. */
export function usePublisherKeyBackend(): FakeBackend {
  let tmpDir: string;
  let stderr = '';
  const requests: string[] = [];
  const signed: SignedPayment[] = [];
  const backend = defaultBackend();

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-publisher-key-test-'));
    vi.stubEnv('HOME', tmpDir);
    vi.stubEnv('PAPERWALL_PRIVATE_KEY', TEST_PRIVATE_KEY);
    fs.mkdirSync(path.join(tmpDir, '.paperwall'));
    fs.writeFileSync(path.join(tmpDir, '.paperwall', 'budget.json'), JSON.stringify({ dailyMax: '5.00' }));

    requests.length = 0;
    signed.length = 0;
    stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });

    Object.assign(backend, defaultBackend());

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === PAGE_URL) return page();

      const network = RPC_HOSTS[new URL(url).hostname];
      if (network) {
        if (!backend.balances) throw new Error('RPC down');
        return json({ jsonrpc: '2.0', id: 1, result: `0x${(backend.balances[network] ?? 0).toString(16)}` });
      }

      requests.push(url);
      if (url === `${FACILITATOR}/supported`) return backend.supported?.() ?? supportedResponse(backend.wallets);
      signed.push(JSON.parse(String(init?.body)) as SignedPayment);
      if (url === PUBLISHER_URL) {
        return json({ success: true, txHash: '0xserver', content: 'Full', contentType: 'text/html' });
      }
      return backend.settle();
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function page(): Response {
    const signal = {
      x402Version: 2,
      mode: backend.mode,
      facilitatorUrl: FACILITATOR,
      publisherKey: backend.publisherKey,
      ...(backend.mode === 'server' ? { paymentUrl: PUBLISHER_URL } : {}),
      accepts: backend.offers.map((offer) => ({ scheme: 'exact', amount: '10000', ...offer })),
    };
    const content = Buffer.from(JSON.stringify(signal)).toString('base64');
    return new Response(`<html><head><meta name="x402-payment-required" content="${content}"></head><body>Article</body></html>`, {
      headers: { 'Content-Type': 'text/html' },
    });
  }

  async function pay(options: { network?: string; optimistic?: boolean } = {}): ReturnType<typeof fetchWithPayment> {
    return fetchWithPayment(PAGE_URL, { optimistic: false, ...options });
  }

  function paid(): Array<[string, string]> {
    return signed.map(({ paymentPayload: { accepted, payload } }) => {
      expect(payload.authorization.to).toBe(accepted.payTo);
      return [accepted.network, accepted.payTo];
    });
  }

  function history(): Array<Record<string, unknown>> {
    const file = path.join(tmpDir, '.paperwall', 'history.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  return { backend, requests, signed, stderr: () => stderr, pay, paid, history };
}
