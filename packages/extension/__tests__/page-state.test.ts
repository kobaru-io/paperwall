import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createStorageMock } from './helpers/storage-mock.js';

const session = createStorageMock();
const local = createStorageMock();
vi.stubGlobal('chrome', { storage: { session, local } });

import {
  currentRequestId,
  deactivatePage,
  forgetTab,
  getActivePage,
  getPagePayment,
  isPageOpen,
  markInterruptedPayments,
  setActivePage,
  setPagePayment,
  updateActivePage,
  type ActivePageState,
} from '../src/background/page-state.js';

const URL_A = 'https://example.com/article';
const URL_B = 'https://example.com/other';

function page(overrides: Partial<ActivePageState> = {}): ActivePageState {
  return {
    pageId: 'doc-1',
    requestId: 'req-1',
    active: true,
    origin: 'https://example.com',
    url: URL_A,
    facilitatorUrl: 'https://gateway.kobaru.io',
    price: '10000',
    network: 'eip155:324705682',
    mode: 'client',
    signal: { x402Version: 2, resource: { url: URL_A }, accepts: [] },
    optimistic: true,
    ...overrides,
  };
}

const receipt = { txHash: '0xabc', network: 'eip155:324705682', amount: '10000', from: '0x1', to: '0x2' };
const paid = { status: 'paid', receipt } as const;

describe('page state', () => {
  beforeEach(async () => {
    session._reset();
    await local.set({ wallet: {} });
  });

  it('is not kept for a reader without a wallet', async () => {
    local._reset();

    expect(await setActivePage(7, page())).toBe(false);
    expect(session._getStore()).toEqual({});
  });

  it('is kept in session storage, so it outlives the service worker', async () => {
    await setActivePage(7, page());

    expect(Object.values(session._getStore())).toEqual([page()]);
    expect(await getActivePage(7)).toEqual(page());
  });

  it('ignores an update for a page the reader already left', async () => {
    await setActivePage(1, page({ pageId: 'doc-2' }));

    await updateActivePage(1, page(), { network: 'eip155:8453' });

    expect((await getActivePage(1))?.network).toBe('eip155:324705682');
  });

  it('does not lose an update to another one that runs at the same time', async () => {
    await setActivePage(1, page());

    await Promise.all([
      updateActivePage(1, page(), { price: '20000' }),
      updateActivePage(1, page(), { network: 'eip155:8453' }),
    ]);

    expect(await getActivePage(1)).toMatchObject({ price: '20000', network: 'eip155:8453' });
  });

  it('only deactivates the document that left', async () => {
    await setActivePage(1, page({ pageId: 'doc-2' }));

    await deactivatePage(1, 'doc-1');
    expect(await isPageOpen(1, page({ pageId: 'doc-2' }))).toBe(true);

    await deactivatePage(1, 'doc-2');
    expect(await isPageOpen(1, page({ pageId: 'doc-2' }))).toBe(false);
  });

  it('answers with the newest request ID of the same page', async () => {
    await setActivePage(1, page({ requestId: 'req-2' }));
    expect(await currentRequestId(1, page())).toBe('req-2');

    await setActivePage(1, page({ pageId: 'doc-2', requestId: 'req-3' }));
    expect(await currentRequestId(1, page())).toBe('req-1');
  });
});

describe('page payments', () => {
  beforeEach(async () => {
    session._reset();
    await local.set({ wallet: {} });
  });

  it('are kept while another page is shown in the tab', async () => {
    await setPagePayment(1, page(), paid);
    await setActivePage(1, page({ pageId: 'doc-2', url: URL_B }));
    await setPagePayment(1, page({ url: URL_B }), { status: 'settling' });

    expect(await getPagePayment(1, page())).toEqual(paid);
  });

  it('count an anchor as the same page and a hash route as another one', async () => {
    await setPagePayment(1, page(), paid);

    expect(await getPagePayment(1, page({ url: `${URL_A}#part-2` }))).toEqual(paid);
    expect(await getPagePayment(1, page({ url: `${URL_A}#/chapter-2` }))).toBeUndefined();
    expect(await getPagePayment(1, page({ url: `${URL_A}#!chapter-2` }))).toBeUndefined();
  });

  it.each([
    ['another document at the same URL', { pageId: 'doc-2' }],
    ['another URL in the same document', { url: URL_B }],
  ])('do not carry over to %s', async (_name, change) => {
    await setPagePayment(1, page(), paid);
    expect(await getPagePayment(1, page(change))).toBeUndefined();
  });

  it('can be taken back when the page was not charged', async () => {
    await setPagePayment(1, page(), { status: 'settling' });
    await setPagePayment(1, page(), null);
    expect(await getPagePayment(1, page())).toBeUndefined();
  });

  it('become unknown when a restart interrupted them', async () => {
    await setPagePayment(1, page(), { status: 'settling' });
    await setPagePayment(1, page({ url: URL_B }), paid);

    await markInterruptedPayments();

    expect(await getPagePayment(1, page())).toEqual({ status: 'unknown' });
    expect(await getPagePayment(1, page({ url: URL_B }))).toEqual(paid);
  });

  it('are forgotten with their tab only', async () => {
    for (const tabId of [1, 12]) {
      await setActivePage(tabId, page());
      await setPagePayment(tabId, page(), paid);
    }

    await forgetTab(1);

    expect(await getActivePage(1)).toBeUndefined();
    expect(await getPagePayment(1, page())).toBeUndefined();
    expect(await getPagePayment(12, page())).toEqual(paid);
  });
});
