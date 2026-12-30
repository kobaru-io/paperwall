import { vi, beforeEach, afterEach, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { verifyTypedData } from 'viem';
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

/** EIP-3009 message that moves the money: the USDC contract checks its signature. */
const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;

// -- Types ---

interface SignedPayment {
  readonly accepted: { readonly network: string };
  readonly payload: {
    readonly signature: `0x${string}`;
    readonly authorization: {
      readonly to: `0x${string}`;
      readonly value: string;
      readonly validAfter: string;
      readonly validBefore: string;
      readonly nonce: `0x${string}`;
    };
  };
}

/** What the fake site, facilitator and RPC do. Reset before each test. */
export interface PaidSite {
  /** Offers of the page: network and price in atomic units. Any value, so that a test can break them. */
  offers: ReadonlyArray<{ readonly network: string; readonly amount?: unknown; readonly asset?: unknown }>;
  /** Balance on each network. A network left out makes its RPC fail. */
  balances: Record<string, number>;
  /** Runs before a payment is answered. Throw to fail the payment. */
  onPayment: () => Promise<void>;
  /** Answer payments with this status and a body that never ends. */
  unfinishedStatus: number | undefined;
  /** Send a body that never ends before the payment: the first 402 and /supported. */
  unfinishedBeforePayment: boolean;
  /** Overrides the PAYMENT-RESPONSE header of the 402 route. */
  claimed: { readonly network?: string; readonly payer?: string };
  /** Networks of the payments that were signed and sent. */
  readonly signed: string[];
  readonly history: () => Array<Record<string, unknown>>;
  readonly writeBudget: (limits: Record<string, string>) => void;
  /** Write network.json as is, so that a test can break it. */
  readonly writeNetworkPreference: (content: string) => void;
}

/** URL of the paid page for each way a site can ask for payment. */
export const PAGES = {
  '402': `${SITE}/402`,
  client: `${SITE}/client`,
  server: `${SITE}/server`,
} as const;

/** URL of a page of the same site that asks for no payment. */
export const FREE_PAGE = `${SITE}/free`;

// -- Public API ---

/**
 * Install a fake paid site for every test of the current describe or file.
 * A test fails if any payment it sent was not signed for an offer of the page.
 */
export function usePaidSite(): PaidSite {
  let home: string;
  const signed: string[] = [];
  const checks: Array<Promise<string | undefined>> = [];
  const configFile = (name: string): string => path.join(home, '.paperwall', name);
  const writeConfigFile = (name: string, content: string): void => {
    fs.mkdirSync(path.join(home, '.paperwall'), { recursive: true });
    fs.writeFileSync(configFile(name), content);
  };

  const site: PaidSite = {
    offers: [],
    balances: {},
    onPayment: async () => {},
    unfinishedStatus: undefined,
    unfinishedBeforePayment: false,
    claimed: {},
    signed,
    history: () => fs.existsSync(configFile('history.jsonl'))
      ? fs.readFileSync(configFile('history.jsonl'), 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
      : [],
    writeBudget: (limits) => writeConfigFile('budget.json', JSON.stringify(limits)),
    writeNetworkPreference: (content) => writeConfigFile('network.json', content),
  };

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'paperwall-paid-site-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('PAPERWALL_PRIVATE_KEY', TEST_PRIVATE_KEY);
    vi.stubEnv('PAPERWALL_NETWORK', undefined);
    vi.stubEnv('PAPERWALL_OPTIMISTIC', 'false');
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => answer(site, checks, new Request(input, init), init?.signal));
    signed.length = 0;
    checks.length = 0;
    site.offers = [{ network: SKALE_TEST, amount: '10000' }];
    site.balances = Object.fromEntries([...getAllNetworks().keys()].map((network) => [network, 5_000_000]));
    site.onPayment = async () => {};
    site.unfinishedStatus = undefined;
    site.unfinishedBeforePayment = false;
    site.claimed = {};
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
    // Checked here because the agent turns an error of the site into a normal result
    const problems = (await Promise.all(checks)).filter((problem) => problem !== undefined);
    expect(problems, 'payments that do not match an offer of the page').toEqual([]);
  });

  return site;
}

// -- Internal Helpers ---

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64');

async function answer(
  site: PaidSite,
  checks: Array<Promise<string | undefined>>,
  request: Request,
  signal?: AbortSignal | null,
): Promise<Response> {
  for (const [network, { rpcUrl }] of getAllNetworks()) {
    if (request.url === new URL(rpcUrl).href) return answerBalance(site, network, request);
  }

  const accepts = site.offers.map((offer) => ({
    scheme: 'exact',
    asset: getNetwork(offer.network).usdcAddress,
    payTo: PUBLISHER,
    maxTimeoutSeconds: 60,
    extra: { name: 'USDC', version: '2' },
    ...offer,
  }));

  switch (new URL(request.url).pathname) {
    case '/402': {
      const header = request.headers.get('payment-signature');
      if (!header) {
        const { body } = site.unfinishedBeforePayment ? answerUnfinished(402, signal) : new Response('{}');
        return new Response(body, { status: 402, headers: { 'PAYMENT-REQUIRED': encode({ x402Version: 2, resource: { url: request.url }, accepts }) } });
      }
      const network = await receivePayment(site, checks, JSON.parse(Buffer.from(header, 'base64').toString()) as SignedPayment);
      if (site.unfinishedStatus) return answerUnfinished(site.unfinishedStatus, signal);
      return new Response('paid', { headers: { 'PAYMENT-RESPONSE': encode({ success: true, transaction: '0xtx', network, payer: PAYER, ...site.claimed }) } });
    }
    case '/client':
    case '/server': {
      const mode = new URL(request.url).pathname.slice(1);
      const signal = { x402Version: 2, mode, facilitatorUrl: SITE, publisherKey: 'kbr_pub_abc123', paymentUrl: `${SITE}/pay`, accepts };
      return new Response(`<meta name="x402-payment-required" content="${encode(signal)}">`, { headers: { 'Content-Type': 'text/html' } });
    }
    case '/free':
      return new Response('free', { headers: { 'Content-Type': 'text/html' } });
    case '/supported':
      if (site.unfinishedBeforePayment) return answerUnfinished(200, signal);
      return Response.json({ kinds: accepts.map(({ network }) => ({ scheme: 'exact', network, extra: { name: 'USDC', version: '2', asset: getNetwork(network).usdcAddress } })) });
    case '/settle':
    case '/pay': {
      const body = (await request.json()) as { paymentPayload: SignedPayment };
      const network = await receivePayment(site, checks, body.paymentPayload);
      if (site.unfinishedStatus) return answerUnfinished(site.unfinishedStatus, signal);
      return Response.json({ success: true, transaction: '0xtx', txHash: '0xtx', network, content: 'paid', contentType: 'text/html' });
    }
    default:
      throw new Error(`Unexpected request: ${request.url}`);
  }
}

async function receivePayment(site: PaidSite, checks: Array<Promise<string | undefined>>, payment: SignedPayment): Promise<string> {
  const { network } = payment.accepted;
  (site.signed as string[]).push(network);
  checks.push(findProblem(site.offers, payment).catch((error: unknown) => `unreadable payment: ${String(error)}`));
  await site.onPayment();
  return network;
}

/** Say what is wrong with a payment, judging only by what was signed. */
async function findProblem(offers: PaidSite['offers'], { accepted, payload }: SignedPayment): Promise<string | undefined> {
  const { chainId, usdcAddress } = getNetwork(accepted.network);
  const { to, value, validAfter, validBefore, nonce } = payload.authorization;
  const valid = await verifyTypedData({
    address: PAYER,
    domain: { name: 'USDC', version: '2', chainId, verifyingContract: usdcAddress },
    types: TRANSFER_TYPES,
    primaryType: 'TransferWithAuthorization',
    message: { from: PAYER, to, value: BigInt(value), validAfter: BigInt(validAfter), validBefore: BigInt(validBefore), nonce },
    signature: payload.signature,
  });
  if (!valid) return `invalid signature for USDC on ${accepted.network}`;

  const offered = offers.some((offer) => offer.network === accepted.network && offer.amount === value);
  if (!offered || to.toLowerCase() !== PUBLISHER.toLowerCase()) return `signed ${value} to ${to} on ${accepted.network}`;
  return undefined;
}

/** Send the headers and hold the body until the request is aborted, like fetch does. */
function answerUnfinished(status: number, signal?: AbortSignal | null): Response {
  return new Response(new ReadableStream({
    start: (controller) => signal?.addEventListener('abort', () => controller.error(signal.reason)),
  }), { status });
}

async function answerBalance(site: PaidSite, network: string, request: Request): Promise<Response> {
  const { params } = (await request.json()) as { params: [{ data: string }] };
  const asksForPayer = params[0].data.endsWith(PAYER.slice(2).toLowerCase());
  const balance = site.balances[network];
  if (balance === undefined || !asksForPayer) throw new TypeError('fetch failed');
  return Response.json({ jsonrpc: '2.0', id: 1, result: `0x${balance.toString(16)}` });
}
