import { vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { getAllNetworks, getNetwork } from '../../networks.js';

// -- Constants ---

export const SKALE_TEST = 'eip155:324705682';
export const BASE_TEST = 'eip155:84532';
export const SKALE_REAL = 'eip155:1187947933';
export const BASE_REAL = 'eip155:8453';

/** Address of the key the tests sign with (well-known Hardhat test key). */
export const PAYER = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const TEST_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const PUBLISHER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const SITE = 'https://site.example';

// -- Types ---

/** What the fake site, facilitator and RPC do. Reset before each test. */
export interface PaidSite {
  /** Offers of the page: network and price in atomic units. */
  offers: ReadonlyArray<{ readonly network: string; readonly amount: string }>;
  /** Balance on each network. A network left out makes its RPC fail. */
  balances: Record<string, number>;
  /** Runs before a payment is answered. Throw to fail the payment. */
  onPayment: () => Promise<void>;
  /** Overrides the PAYMENT-RESPONSE header of the 402 route. */
  claimed: { readonly network?: string; readonly payer?: string };
  /** Networks of the payments that were signed and sent. */
  readonly signed: string[];
  readonly history: () => Array<Record<string, unknown>>;
  readonly writeBudget: (limits: Record<string, string>) => void;
}

/** URL of the paid page for each way a site can ask for payment. */
export const PAGES = {
  '402': `${SITE}/402`,
  client: `${SITE}/client`,
  server: `${SITE}/server`,
} as const;

// -- Public API ---

/** Install a fake paid site for every test of the current describe or file. */
export function usePaidSite(): PaidSite {
  let home: string;
  const signed: string[] = [];
  const configFile = (name: string): string => path.join(home, '.paperwall', name);

  const site: PaidSite = {
    offers: [],
    balances: {},
    onPayment: async () => {},
    claimed: {},
    signed,
    history: () => fs.existsSync(configFile('history.jsonl'))
      ? fs.readFileSync(configFile('history.jsonl'), 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
      : [],
    writeBudget: (limits) => {
      fs.mkdirSync(path.join(home, '.paperwall'), { recursive: true });
      fs.writeFileSync(configFile('budget.json'), JSON.stringify(limits));
    },
  };

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-paid-site-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('PAPERWALL_PRIVATE_KEY', TEST_PRIVATE_KEY);
    vi.stubEnv('PAPERWALL_NETWORK', undefined);
    vi.stubEnv('PAPERWALL_OPTIMISTIC', 'false');
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => answer(site, new Request(input, init)));
    signed.length = 0;
    site.offers = [{ network: SKALE_TEST, amount: '10000' }];
    site.balances = Object.fromEntries([...getAllNetworks().keys()].map((network) => [network, 5_000_000]));
    site.onPayment = async () => {};
    site.claimed = {};
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  return site;
}

// -- Internal Helpers ---

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64');

async function answer(site: PaidSite, request: Request): Promise<Response> {
  for (const [network, { rpcUrl }] of getAllNetworks()) {
    if (request.url === new URL(rpcUrl).href) return answerBalance(site, network, request);
  }

  const accepts = site.offers.map((offer) => ({
    ...offer,
    scheme: 'exact',
    asset: getNetwork(offer.network).usdcAddress,
    payTo: PUBLISHER,
    maxTimeoutSeconds: 60,
    extra: { name: 'USDC', version: '2' },
  }));

  switch (new URL(request.url).pathname) {
    case '/402': {
      const header = request.headers.get('payment-signature');
      if (!header) {
        return new Response('{}', { status: 402, headers: { 'PAYMENT-REQUIRED': encode({ x402Version: 2, resource: { url: request.url }, accepts }) } });
      }
      const network = await receivePayment(site, JSON.parse(Buffer.from(header, 'base64').toString()));
      return new Response('paid', { headers: { 'PAYMENT-RESPONSE': encode({ success: true, transaction: '0xtx', network, payer: PAYER, ...site.claimed }) } });
    }
    case '/client':
    case '/server': {
      const mode = new URL(request.url).pathname.slice(1);
      const signal = { x402Version: 2, mode, facilitatorUrl: SITE, siteKey: 'kbr_pub_abc123', paymentUrl: `${SITE}/pay`, accepts };
      return new Response(`<meta name="x402-payment-required" content="${encode(signal)}">`, { headers: { 'Content-Type': 'text/html' } });
    }
    case '/supported':
      return Response.json({ kinds: accepts.map(({ network, asset }) => ({ scheme: 'exact', network, extra: { name: 'USDC', version: '2', asset } })) });
    case '/settle':
    case '/pay': {
      const body = (await request.json()) as { paymentPayload: unknown };
      const network = await receivePayment(site, body.paymentPayload);
      return Response.json({ success: true, transaction: '0xtx', txHash: '0xtx', network, content: 'paid', contentType: 'text/html' });
    }
    default:
      throw new Error(`Unexpected request: ${request.url}`);
  }
}

async function receivePayment(site: PaidSite, payload: unknown): Promise<string> {
  const { network } = (payload as { accepted: { network: string } }).accepted;
  (site.signed as string[]).push(network);
  await site.onPayment();
  return network;
}

async function answerBalance(site: PaidSite, network: string, request: Request): Promise<Response> {
  const { params } = (await request.json()) as { params: [{ data: string }] };
  const asksForPayer = params[0].data.endsWith(PAYER.slice(2).toLowerCase());
  const balance = site.balances[network];
  if (balance === undefined || !asksForPayer) throw new TypeError('fetch failed');
  return Response.json({ jsonrpc: '2.0', id: 1, result: `0x${balance.toString(16)}` });
}
