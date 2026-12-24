// ── Active Page State ────────────────────────────────────────────
// Remembers the Paperwall page open in each tab. It lives in
// chrome.storage.session because the browser stops an idle service worker,
// and in-memory state would be lost while the page is still open.

const KEY_PREFIX = 'activePage:';

// ── Types ────────────────────────────────────────────────────────

export interface PageReceipt {
  readonly txHash: string;
  readonly network: string;
  readonly amount: string;
  readonly from: string;
  readonly to: string;
  readonly payer?: string;
}

export interface ActivePageState {
  /** Identifies one loaded document: a reload or a navigation gets a new ID. */
  readonly pageId: string;
  /** Request ID the publisher SDK is listening for, when the page sent one. */
  readonly requestId?: string;
  /** False once the reader left the page or the page removed its signal. */
  readonly active: boolean;
  /** True once this page was paid, so it must not be charged again. */
  readonly paid: boolean;
  /** Set when the settlement of a paid page is confirmed. */
  readonly receipt?: PageReceipt;
  readonly origin: string;
  readonly url: string;
  readonly facilitatorUrl: string;
  readonly price: string;
  readonly network: string;
  readonly mode: string;
  readonly siteKey?: string;
  readonly autoPayReason?: string;
  readonly signal: {
    readonly x402Version: number;
    readonly resource: { readonly url: string; readonly mimeType?: string };
    readonly accepts: Array<{
      scheme: string;
      network: string;
      amount: string;
      asset: string;
      payTo: string;
      maxTimeoutSeconds?: number;
      extra?: Record<string, unknown>;
    }>;
  };
  readonly optimistic: boolean;
}

type PageIdentity = Pick<ActivePageState, 'pageId' | 'url'>;

// ── Write Queue ──────────────────────────────────────────────────
// One queue for every write, so a slow balance check cannot overwrite the
// `paid` mark written by a payment that finished in the meantime.

let writeQueue: Promise<void> = Promise.resolve();

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task);
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

// ── Public API ───────────────────────────────────────────────────

export async function getActivePage(tabId: number): Promise<ActivePageState | undefined> {
  const key = KEY_PREFIX + tabId;
  const data = await chrome.storage.session.get(key);
  return data[key] as ActivePageState | undefined;
}

/**
 * Stores a newly announced page. When the same document announces the same URL
 * again (an SDK that re-mounted, for example), the paid mark and the receipt
 * are kept. Returns the previous state of that same page, if there was one.
 */
export function announceActivePage(
  tabId: number,
  state: ActivePageState,
): Promise<{ readonly page: ActivePageState; readonly previous?: ActivePageState }> {
  return enqueueWrite(async () => {
    const stored = await getActivePage(tabId);
    const previous = stored && isSamePage(stored, state) ? stored : undefined;
    const page: ActivePageState = previous
      ? { ...state, paid: state.paid || previous.paid, receipt: previous.receipt }
      : state;
    await chrome.storage.session.set({ [KEY_PREFIX + tabId]: page });
    return { page, previous };
  });
}

/**
 * Applies `changes` if the tab still shows `page`. Does nothing after the
 * reader moved on, so a late result never lands on another page.
 */
export function updateActivePage(
  tabId: number,
  page: PageIdentity,
  changes: Partial<ActivePageState>,
): Promise<void> {
  return enqueueWrite(async () => {
    const stored = await getActivePage(tabId);
    if (!stored || !isSamePage(stored, page)) return;
    await chrome.storage.session.set({ [KEY_PREFIX + tabId]: { ...stored, ...changes } });
  });
}

/** Marks the page as no longer shown. Ignored when another document took over. */
export function deactivatePage(tabId: number, pageId: string): Promise<void> {
  return enqueueWrite(async () => {
    const stored = await getActivePage(tabId);
    if (!stored || stored.pageId !== pageId) return;
    await chrome.storage.session.set({ [KEY_PREFIX + tabId]: { ...stored, active: false } });
  });
}

export function removeActivePage(tabId: number): Promise<void> {
  return enqueueWrite(() => chrome.storage.session.remove(KEY_PREFIX + tabId));
}

/**
 * Request ID the SDK on `page` listens for right now. An SDK that re-mounted
 * during a settlement listens for a newer ID than the one that started it.
 */
export async function currentRequestId(
  tabId: number,
  page: PageIdentity & Pick<ActivePageState, 'requestId'>,
  fallback: string,
): Promise<string> {
  const stored = await getActivePage(tabId);
  const latest = stored && isSamePage(stored, page) ? stored.requestId : undefined;
  return latest ?? page.requestId ?? fallback;
}

// ── Internal Helpers ─────────────────────────────────────────────

function isSamePage(a: PageIdentity, b: PageIdentity): boolean {
  return a.pageId === b.pageId && withoutHash(a.url) === withoutHash(b.url);
}

function withoutHash(url: string): string {
  const index = url.indexOf('#');
  return index === -1 ? url : url.slice(0, index);
}
