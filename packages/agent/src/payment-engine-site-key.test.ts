import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { fetchWithPayment, flushPendingSettlements } from './payment-engine.js';

const PAGE_URL = 'https://example.com/article';
const FACILITATOR = 'https://gateway.kobaru.io';
const PUBLISHER_URL = 'https://example.com/pay';
const SITE_KEY = 'kbr_pub_abc123';
const NEUTRAL_MESSAGE = 'The payment could not be completed. You were not charged.';

const SKALE = 'eip155:324705682';
const BASE = 'eip155:84532';
const USDC: Readonly<Record<string, string>> = {
  [SKALE]: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
  [BASE]: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
};
const RPC_HOSTS: Readonly<Record<string, string>> = {
  'base-sepolia-testnet.skalenodes.com': SKALE,
  'sepolia.base.org': BASE,
};

const WALLET_A = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const WALLET_B = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';

// Well-known Hardhat test key
const TEST_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';

interface Offer {
  readonly network: string;
  readonly payTo?: string;
}

interface Backend {
  offers: readonly Offer[];
  mode: 'client' | 'server';
  siteKey: string | undefined;
  /** Wallet that /supported returns for each network, or null for a network without one. */
  wallets: Readonly<Record<string, unknown>>;
  /** Balance of the reader on each network. Undefined makes the RPC fail. */
  balances: Readonly<Record<string, number>> | undefined;
  supported: () => Response;
  settle: () => Response;
}

interface SignedPayment {
  readonly paymentPayload: {
    readonly accepted: { readonly network: string; readonly payTo: string; readonly extra: Record<string, unknown> };
    readonly payload: { readonly authorization: { readonly to: string } };
  };
  readonly paymentRequirements?: { readonly payTo: string; readonly extra: Record<string, unknown> };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('fetchWithPayment with a site key', () => {
  let tmpDir: string;
  let backend: Backend;
  let requests: string[];
  let signed: SignedPayment[];
  let stderr: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-site-key-test-'));
    vi.stubEnv('HOME', tmpDir);
    vi.stubEnv('PAPERWALL_PRIVATE_KEY', TEST_PRIVATE_KEY);
    fs.mkdirSync(path.join(tmpDir, '.paperwall'));
    fs.writeFileSync(path.join(tmpDir, '.paperwall', 'budget.json'), JSON.stringify({ dailyMax: '5.00' }));

    requests = [];
    signed = [];
    stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });

    backend = {
      offers: [{ network: SKALE }],
      mode: 'client',
      siteKey: SITE_KEY,
      wallets: { [SKALE]: WALLET_A },
      balances: { [SKALE]: 5_000_000, [BASE]: 5_000_000 },
      supported: () => json({
        kinds: Object.entries(backend.wallets).map(([network, payTo]) => ({
          x402Version: 2,
          scheme: 'exact',
          network,
          extra: { asset: USDC[network], decimals: 6, name: 'USDC', version: '2', ...(payTo !== null ? { payTo } : {}) },
        })),
      }),
      settle: () => json({ success: true, transaction: '0xsettled', network: SKALE }),
    };

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === PAGE_URL) return page();

      const network = RPC_HOSTS[new URL(url).hostname];
      if (network) {
        if (!backend.balances) throw new Error('RPC down');
        return json({ jsonrpc: '2.0', id: 1, result: `0x${(backend.balances[network] ?? 0).toString(16)}` });
      }

      requests.push(url);
      if (url === `${FACILITATOR}/supported`) return backend.supported();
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
      siteKey: backend.siteKey,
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

  /** Network and wallet of every payment that was signed and sent. */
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

  describe('wallet', () => {
    it('pays the registered wallet when the page has only the key', async () => {
      const result = await pay();

      expect(result).toMatchObject({ ok: true, payment: { payTo: WALLET_A, network: SKALE } });
      expect(paid()).toEqual([[SKALE, WALLET_A]]);
      expect(requests).toEqual([`${FACILITATOR}/supported`, `${FACILITATOR}/settle`]);
    });

    it('checksums the registered wallet', async () => {
      backend.wallets = { [SKALE]: WALLET_A.toLowerCase() };
      await pay();
      expect(paid()).toEqual([[SKALE, WALLET_A]]);
    });

    it('pays the wallet of the page when it has both', async () => {
      backend.offers = [{ network: SKALE, payTo: WALLET_B }];
      await pay();
      expect(paid()).toEqual([[SKALE, WALLET_B]]);
    });

    it('skips a network without a wallet, even with a higher priority', async () => {
      backend.offers = [{ network: SKALE }, { network: BASE }];
      backend.wallets = { [BASE]: WALLET_B };
      await pay();
      expect(paid()).toEqual([[BASE, WALLET_B]]);
    });

    it('never uses the wallet of another offer in a mixed page', async () => {
      backend.offers = [{ network: SKALE }, { network: BASE, payTo: WALLET_B }];
      backend.wallets = { [SKALE]: null, [BASE]: WALLET_B };
      await pay();
      expect(paid()).toEqual([[BASE, WALLET_B]]);
    });

    it('fills only the offers without a wallet in a mixed page', async () => {
      backend.offers = [{ network: SKALE }, { network: BASE, payTo: WALLET_B }];
      backend.wallets = { [SKALE]: WALLET_A, [BASE]: WALLET_A };
      await pay();
      await pay({ network: BASE });
      expect(paid()).toEqual([[SKALE, WALLET_A], [BASE, WALLET_B]]);
    });

    it.each([
      ['missing', null],
      ['malformed', '0x12'],
      ['not a string', 42],
    ])('does not pay when the wallet in /supported is %s', async (_name, payTo) => {
      backend.wallets = { [SKALE]: payTo };
      expect(await pay()).toMatchObject({ ok: false, error: 'no_viable_network' });
      expect(signed).toEqual([]);
    });

    it('does not pay when no offered network is in /supported', async () => {
      backend.wallets = { [BASE]: WALLET_B };
      expect(await pay()).toMatchObject({ ok: false, error: 'no_viable_network' });
      expect(signed).toEqual([]);
    });

    it('uses the wallet of the network forced with --network', async () => {
      backend.offers = [{ network: SKALE }, { network: BASE }];
      backend.wallets = { [SKALE]: WALLET_A, [BASE]: WALLET_B };
      await pay({ network: BASE });
      expect(paid()).toEqual([[BASE, WALLET_B]]);
    });

    it('refuses --network when that network has no wallet', async () => {
      backend.offers = [{ network: SKALE }, { network: BASE }];
      expect(await pay({ network: BASE })).toMatchObject({ ok: false, error: 'unsupported_network' });
      expect(signed).toEqual([]);
    });

    it('falls back to the first offer with a wallet when the balances are unavailable', async () => {
      backend.offers = [{ network: SKALE }, { network: BASE }];
      backend.wallets = { [BASE]: WALLET_B };
      backend.balances = undefined;
      await pay();
      expect(paid()).toEqual([[BASE, WALLET_B]]);
    });

    it('pays the new wallet when it changes between two payments', async () => {
      await pay();
      backend.wallets = { [SKALE]: WALLET_B };
      await pay();
      expect(paid()).toEqual([[SKALE, WALLET_A], [SKALE, WALLET_B]]);
    });

    it.each([
      ['server mode', 'server', SITE_KEY],
      ['a page without a key', 'client', undefined],
    ] as const)('still requires a wallet in %s', async (_name, mode, siteKey) => {
      backend.mode = mode;
      backend.siteKey = siteKey;
      expect(await pay()).toMatchObject({ ok: false, error: 'invalid_meta_tag' });
      expect(requests).toEqual([]);
    });

    it('drops an offer without a wallet on a page without a key', async () => {
      backend.siteKey = undefined;
      backend.offers = [{ network: SKALE }, { network: BASE, payTo: WALLET_B }];
      backend.wallets = { [SKALE]: null, [BASE]: null };
      await pay();
      expect(paid()).toEqual([[BASE, WALLET_B]]);
    });

    it.each(['client', 'server'] as const)('leaves payTo out of the extra in %s mode', async (mode) => {
      backend.mode = mode;
      backend.offers = [{ network: SKALE, payTo: WALLET_A }];
      expect(await pay()).toMatchObject({ ok: true });

      const extra = { asset: USDC[SKALE], decimals: 6, name: 'USDC', version: '2' };
      expect(signed[0]?.paymentPayload.accepted.extra).toEqual(extra);
      if (mode === 'client') expect(signed[0]?.paymentRequirements?.extra).toEqual(extra);
    });
  });

  describe('refusals', () => {
    const REFUSED = [400, 401, 402, 403, 404, 422, 429, 503];

    it.each(REFUSED)('answers a %i from /settle with the neutral message', async (status) => {
      backend.settle = () => json({ error: 'amount_below_minimum', message: 'Too low' }, status);

      expect(await pay()).toEqual({ ok: false, error: 'payment_not_accepted', message: NEUTRAL_MESSAGE, url: PAGE_URL });
      expect(stderr).toContain(`HTTP ${status}: amount_below_minimum: Too low`);
      expect(history()).toEqual([]);
    });

    it.each(REFUSED)('answers a %i from /supported with the neutral message', async (status) => {
      backend.supported = () => json({ error: 'refused' }, status);

      expect(await pay()).toEqual({ ok: false, error: 'payment_not_accepted', message: NEUTRAL_MESSAGE, url: PAGE_URL });
      expect(stderr).toContain(`HTTP ${status}: refused`);
      expect(signed).toEqual([]);
    });

    it('treats a refusal without a readable body the same way', async () => {
      backend.settle = () => new Response('Forbidden', { status: 403 });
      expect(await pay()).toMatchObject({ error: 'payment_not_accepted', message: NEUTRAL_MESSAGE });
    });

    it('keeps the facilitator error for /supported without a key', async () => {
      backend.siteKey = undefined;
      backend.offers = [{ network: SKALE, payTo: WALLET_A }];
      backend.supported = () => json({}, 429);
      expect(await pay()).toMatchObject({ error: 'facilitator_error' });
    });

    it.each([
      ['a status that may come after the broadcast', () => json({}, 500), 'HTTP 500'],
      ['a conflict', () => json({ error: 'settlement_pending' }, 409), 'HTTP 409'],
      ['a refused status that says the payment is pending', () => json({ errorReason: 'settlement_pending' }, 503), 'HTTP 503'],
      ['a refused status that names a transaction', () => json({ transaction: '0xabc' }, 400), 'HTTP 400'],
    ])('does not say that nothing was charged for %s', async (_name, settle, text) => {
      backend.settle = settle;
      expect(await pay()).toMatchObject({
        error: 'settle_failed',
        message: `Payment settlement failed: Facilitator /settle failed: ${text}`,
      });
    });

    it('records an optimistic refusal as failed', async () => {
      backend.settle = () => json({ error: 'site_key_recipient_mismatch' }, 403);

      expect(await pay({ optimistic: true })).toMatchObject({ ok: true, payment: { status: 'pending' } });
      await flushPendingSettlements();

      expect(history()).toMatchObject([{ status: 'failed', txHash: '', error: NEUTRAL_MESSAGE }]);
      expect(stderr).toContain('HTTP 403: site_key_recipient_mismatch');
    });
  });
});
