// ── Page State ───────────────────────────────────────────────────
// Remembers the Paperwall page open in each tab and what was paid for. It
// lives in chrome.storage.session because the browser stops an idle service
// worker, and in-memory state would be lost while the page is still open.
//
// Payments are kept per loaded document and URL, apart from the page shown in
// the tab: a reader can pay for a page, open another one and come back.

import { pageUrl } from '../shared/page-url.js';

const PAGE_PREFIX = 'activePage:';
const PAYMENTS_PREFIX = 'pagePayments:';

// ── Types ────────────────────────────────────────────────────────

export interface PageReceipt {
  readonly txHash: string;
  readonly network: string;
  readonly amount: string;
  readonly from: string;
  readonly to: string;
  readonly payer?: string;
}

export interface PagePayment {
  /**
   * - `settling`: sent to the facilitator, no answer yet
   * - `paid`: settled
   * - `unknown`: the facilitator gave no clear answer, so it may still settle
   */
  readonly status: 'settling' | 'paid' | 'unknown';
  readonly receipt?: PageReceipt;
}

export interface PageIdentity {
  /** Identifies one loaded document: a reload or a navigation gets a new ID. */
  readonly pageId: string;
  readonly url: string;
}

export interface ActivePageState extends PageIdentity {
  /** Request ID the publisher SDK is listening for, when the page sent one. */
  readonly requestId?: string;
  /** False once the reader left the page or the page removed its signal. */
  readonly active: boolean;
  readonly origin: string;
  readonly facilitatorUrl: string;
  readonly price: string;
  readonly network: string;
  readonly mode: string;
  readonly publisherKey?: string;
  readonly signal: {
    readonly x402Version: number;
    readonly resource: { readonly url: string; readonly mimeType?: string };
    readonly accepts: ReadonlyArray<{
      readonly scheme: string;
      readonly network: string;
      readonly amount: string;
      readonly asset: string;
      /** Missing when the page only names a publisher key. */
      readonly payTo?: string;
      readonly maxTimeoutSeconds?: number;
      readonly extra?: Record<string, unknown>;
    }>;
  };
  readonly optimistic: boolean;
  /** Real networks that refused a signed payment. Cleared when no other real one can be paid. */
  readonly refusedNetworks?: readonly string[];
  /**
   * Set before a payment is signed for a real network. From then on only the reader
   * may use real money, and that payment may go through even after a refusal.
   */
  readonly realPaymentSigned?: boolean;
}

type PagePayments = Readonly<Record<string, PagePayment>>;

// ── Write Queue ──────────────────────────────────────────────────

let writeQueue: Promise<void> = Promise.resolve();

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task);
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

// ── Active Page ──────────────────────────────────────────────────

export function getActivePage(tabId: number): Promise<ActivePageState | undefined> {
  return read<ActivePageState>(PAGE_PREFIX + tabId);
}

/**
 * Remembers the page a tab shows, only for a reader who has a wallet: they agree
 * to the use of their data before creating one. Returns whether it did. The
 * wallet is read inside the queue, or a reader leaving the page could be
 * handled first and the page would stay open. A page that announces itself again
 * keeps what is known about its refused payments.
 */
export function setActivePage(tabId: number, page: ActivePageState): Promise<boolean> {
  return enqueueWrite(async () => {
    const { wallet } = await chrome.storage.local.get('wallet');
    if (!wallet) return false;
    const stored = await getActivePage(tabId);
    const known = stored && isSamePage(stored, page)
      ? { refusedNetworks: stored.refusedNetworks, realPaymentSigned: stored.realPaymentSigned }
      : {};
    await chrome.storage.session.set({ [PAGE_PREFIX + tabId]: { ...page, ...known } });
    return true;
  });
}

/**
 * Applies `changes` if the tab still shows `page`, so a late result never
 * lands on another page.
 */
export function updateActivePage(
  tabId: number,
  page: PageIdentity,
  changes: Partial<ActivePageState>,
): Promise<void> {
  return enqueueWrite(async () => {
    const stored = await getActivePage(tabId);
    if (!stored || !isSamePage(stored, page)) return;
    await chrome.storage.session.set({ [PAGE_PREFIX + tabId]: { ...stored, ...changes } });
  });
}

/** Marks the page as no longer shown. Ignored when another document took over. */
export function deactivatePage(tabId: number, pageId: string): Promise<void> {
  return enqueueWrite(async () => {
    const stored = await getActivePage(tabId);
    if (!stored || stored.pageId !== pageId) return;
    await chrome.storage.session.set({ [PAGE_PREFIX + tabId]: { ...stored, active: false } });
  });
}

export function removeActivePage(tabId: number): Promise<void> {
  return enqueueWrite(() => chrome.storage.session.remove(PAGE_PREFIX + tabId));
}

export async function isPageOpen(tabId: number, page: PageIdentity): Promise<boolean> {
  const stored = await getActivePage(tabId);
  return stored !== undefined && stored.active && isSamePage(stored, page);
}

/**
 * Request ID the SDK on `page` listens for right now. An SDK that re-mounted
 * during a settlement listens for a newer ID than the one that started it.
 */
export async function currentRequestId(
  tabId: number,
  page: PageIdentity & Pick<ActivePageState, 'requestId'>,
): Promise<string | undefined> {
  const stored = await getActivePage(tabId);
  const latest = stored && isSamePage(stored, page) ? stored.requestId : undefined;
  return latest ?? page.requestId;
}

export function isSamePage(a: PageIdentity, b: PageIdentity): boolean {
  return a.pageId === b.pageId && pageUrl(a.url) === pageUrl(b.url);
}

// ── Payments ─────────────────────────────────────────────────────

export async function getPagePayment(
  tabId: number,
  page: PageIdentity,
): Promise<PagePayment | undefined> {
  const payments = await read<PagePayments>(paymentsKey(tabId, page));
  return payments?.[pageUrl(page.url)];
}

/** Records the payment of a page. `null` means the page was not charged. */
export function setPagePayment(
  tabId: number,
  page: PageIdentity,
  payment: PagePayment | null,
): Promise<void> {
  return enqueueWrite(async () => {
    const key = paymentsKey(tabId, page);
    const payments: Record<string, PagePayment> = { ...(await read<PagePayments>(key)) };
    if (payment) payments[pageUrl(page.url)] = payment;
    else delete payments[pageUrl(page.url)];
    await chrome.storage.session.set({ [key]: payments });
  });
}

/**
 * Run once when the service worker starts: nobody is waiting for the
 * settlements that the last one started, so their outcome is unknown.
 */
export function markInterruptedPayments(): Promise<void> {
  return enqueueWrite(async () => {
    const data = await chrome.storage.session.get(null);
    const changed: Record<string, PagePayments> = {};
    for (const [key, value] of Object.entries(data)) {
      if (!key.startsWith(PAYMENTS_PREFIX)) continue;
      const entries = Object.entries(value as PagePayments);
      if (!entries.some(([, payment]) => payment.status === 'settling')) continue;
      changed[key] = Object.fromEntries(
        entries.map(([url, payment]) => [
          url,
          payment.status === 'settling' ? { status: 'unknown' as const } : payment,
        ]),
      );
    }
    if (Object.keys(changed).length > 0) await chrome.storage.session.set(changed);
  });
}

/** Forgets everything about a closed tab. */
export function forgetTab(tabId: number): Promise<void> {
  return enqueueWrite(async () => {
    const data = await chrome.storage.session.get(null);
    const keys = Object.keys(data).filter((key) => key.startsWith(`${PAYMENTS_PREFIX}${tabId}:`));
    await chrome.storage.session.remove([PAGE_PREFIX + tabId, ...keys]);
  });
}

// ── Internal Helpers ─────────────────────────────────────────────

function paymentsKey(tabId: number, page: PageIdentity): string {
  return `${PAYMENTS_PREFIX}${tabId}:${page.pageId}`;
}

async function read<T>(key: string): Promise<T | undefined> {
  const data = await chrome.storage.session.get(key);
  return data[key] as T | undefined;
}
