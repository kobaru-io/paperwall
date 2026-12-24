import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createStorageMock } from './helpers/storage-mock.js';

const session = createStorageMock();
vi.stubGlobal('chrome', { storage: { session } });

import {
  announceActivePage,
  currentRequestId,
  deactivatePage,
  getActivePage,
  removeActivePage,
  updateActivePage,
  type ActivePageState,
} from '../src/background/page-state.js';

function page(overrides: Partial<ActivePageState> = {}): ActivePageState {
  return {
    pageId: 'doc-1',
    requestId: 'req-1',
    active: true,
    paid: false,
    origin: 'https://example.com',
    url: 'https://example.com/article',
    facilitatorUrl: 'https://gateway.kobaru.io',
    price: '10000',
    network: 'eip155:324705682',
    mode: 'client',
    signal: { x402Version: 2, resource: { url: 'https://example.com/article' }, accepts: [] },
    optimistic: true,
    ...overrides,
  };
}

const receipt = {
  txHash: '0xabc',
  network: 'eip155:324705682',
  amount: '10000',
  from: '0x1',
  to: '0x2',
};

describe('active page state', () => {
  beforeEach(() => {
    session._reset();
  });

  it('is kept in session storage, so it outlives the service worker', async () => {
    await announceActivePage(7, page());

    expect(Object.values(session._getStore())).toEqual([page()]);
    expect(await getActivePage(7)).toEqual(page());
  });

  it('keeps the paid mark and receipt when the same page announces itself again', async () => {
    await announceActivePage(1, page());
    await updateActivePage(1, page(), { paid: true, receipt });

    const result = await announceActivePage(1, page({ requestId: 'req-2' }));

    expect(result.page).toMatchObject({ requestId: 'req-2', paid: true, receipt });
    expect(result.previous?.requestId).toBe('req-1');
  });

  it('treats a hash change as the same page', async () => {
    await announceActivePage(1, page({ paid: true }));

    const result = await announceActivePage(1, page({ url: 'https://example.com/article#part-2' }));

    expect(result.page.paid).toBe(true);
  });

  it.each([
    ['another document at the same URL', { pageId: 'doc-2' }],
    ['another URL in the same document', { url: 'https://example.com/other' }],
  ])('does not carry the payment over to %s', async (_name, change) => {
    await announceActivePage(1, page({ paid: true, receipt }));

    const result = await announceActivePage(1, page(change));

    expect(result.previous).toBeUndefined();
    expect(result.page.paid).toBe(false);
    expect(result.page.receipt).toBeUndefined();
  });

  it('ignores an update for a page the reader already left', async () => {
    await announceActivePage(1, page());
    await announceActivePage(1, page({ pageId: 'doc-2' }));

    await updateActivePage(1, page(), { paid: true });

    expect((await getActivePage(1))?.paid).toBe(false);
  });

  it('does not lose the paid mark to an update that runs at the same time', async () => {
    await announceActivePage(1, page());

    await Promise.all([
      updateActivePage(1, page(), { paid: true }),
      updateActivePage(1, page(), { network: 'eip155:8453' }),
    ]);

    expect(await getActivePage(1)).toMatchObject({ paid: true, network: 'eip155:8453' });
  });

  it('only deactivates the document that left', async () => {
    await announceActivePage(1, page({ pageId: 'doc-2' }));

    await deactivatePage(1, 'doc-1');
    expect((await getActivePage(1))?.active).toBe(true);

    await deactivatePage(1, 'doc-2');
    expect((await getActivePage(1))?.active).toBe(false);
  });

  it('forgets the page when its tab closes', async () => {
    await announceActivePage(1, page());
    await removeActivePage(1);
    expect(await getActivePage(1)).toBeUndefined();
  });

  it('answers with the newest request ID of the same page', async () => {
    await announceActivePage(1, page());
    await announceActivePage(1, page({ requestId: 'req-2' }));
    expect(await currentRequestId(1, page(), 'own-id')).toBe('req-2');

    await announceActivePage(1, page({ pageId: 'doc-2', requestId: 'req-3' }));
    expect(await currentRequestId(1, page(), 'own-id')).toBe('req-1');
    expect(await currentRequestId(1, page({ requestId: undefined }), 'own-id')).toBe('own-id');
  });
});
