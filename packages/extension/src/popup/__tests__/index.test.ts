// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Responses = Readonly<Record<string, unknown>>;

const sendMessage = vi.fn();

beforeEach(() => {
  vi.resetModules();
  sendMessage.mockReset();
  document.body.innerHTML = '<main id="app"></main>';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function openPopup(responses: Responses): Promise<void> {
  sendMessage.mockImplementation(async ({ type }: { type: string }) => responses[type]);
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, getManifest: () => ({ version: '0.1.0', name: 'Paperwall' }), getURL: (path: string) => path },
    tabs: { query: vi.fn().mockResolvedValue([{ id: 1 }]) },
    storage: {
      session: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) },
      onChanged: { addListener: vi.fn() },
    },
  });
  const listen = vi.spyOn(document, 'addEventListener');
  await import('../index.js');
  // Run only the listener of this import, not the ones of earlier tests
  const start = listen.mock.calls.find(([type]) => type === 'DOMContentLoaded')?.[1] as () => void;
  listen.mockRestore();
  start();
}

function findButton(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label);
}

function pageWith(fields: Responses): Responses {
  return {
    GET_WALLET_STATE: { success: true, exists: true, unlocked: true, address: '0xABC' },
    GET_PAGE_STATE: {
      success: true, detected: true, origin: 'https://example.com', price: '10000',
      network: 'eip155:324705682', pageId: 'doc-1', url: 'https://example.com/a', ...fields,
    },
    GET_HISTORY: { success: true, records: [] },
    GET_NETWORK_PREFERENCE: { success: true, preference: null },
  };
}

it('asks for consent before the wallet setup', async () => {
  await openPopup({ GET_WALLET_STATE: { exists: false } });

  await vi.waitFor(() => expect(document.querySelector('button')?.textContent).toBe('I agree'));
  expect(document.querySelector('input[type="password"]')).toBeNull();

  document.querySelector('button')!.click();
  expect(document.querySelector('input[type="password"]')).not.toBeNull();
});

it('hands the network preference of the page back when paying', async () => {
  const networkPreference = { order: ['base'], fallback: true };
  await openPopup({ ...pageWith({ networkPreference }), SIGN_AND_PAY: { success: false, error: 'x' } });
  await vi.waitFor(() => expect(findButton('Pay $0.01 once')).toBeDefined());

  findButton('Pay $0.01 once')!.click();

  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'SIGN_AND_PAY', networkPreference }),
  ));
});

it('opens Settings at the preferred network from a prompt that it blocks', async () => {
  // jsdom does not scroll
  Element.prototype.scrollIntoView = vi.fn();
  await openPopup(pageWith({
    networkPreference: { order: ['base'], fallback: false }, networkProblem: 'not_accepted',
  }));
  await vi.waitFor(() => expect(document.querySelector('.payment-alert')?.textContent)
    .toBe("This site doesn't accept Base, your preferred network."));

  findButton('Open Settings')!.click();

  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe('Preferred network'));
  const section = document.querySelector('.settings-network-section');
  expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toEqual([section]);
});

it('leaves the focus on the tab when Settings is opened by its tab', async () => {
  await openPopup(pageWith({ payment: 'paid' }));
  await vi.waitFor(() => expect(findButton('Settings')).toBeDefined());

  findButton('Settings')!.focus();
  findButton('Settings')!.click();

  await vi.waitFor(() => expect(document.querySelector('.settings-network-section')).not.toBeNull());
  expect(document.activeElement).toBe(findButton('Settings'));
});

describe('a prompt for another network', () => {
  const SKALE_MAINNET = 'eip155:1187947933';
  const BASE_MAINNET = 'eip155:8453';
  const first = { network: SKALE_MAINNET, refusedNetworks: [], canAfford: true };
  const second = { network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET], canAfford: true };

  /** Opens the popup on SKALE Mainnet. The page state is then the one in `after`. */
  async function openAndPay(after: Responses): Promise<string[]> {
    const responses = pageWith(first);
    const paidOn: string[] = [];
    await openPopup(responses);
    await vi.waitFor(() => expect(document.querySelector('.network-via')?.textContent).toBe('via SKALE Mainnet'));

    sendMessage.mockImplementation(async (message: { type: string; network: string }) => {
      if (message.type === 'GET_PAGE_STATE') return { ...(responses['GET_PAGE_STATE'] as object), ...after };
      if (message.type !== 'SIGN_AND_PAY') return responses[message.type];
      paidOn.push(message.network);
      return { success: false, error: 'Refused', approvalNeeded: paidOn.length === 1 };
    });
    findButton('Pay $0.01 once')!.click();
    return paidOn;
  }

  it('is drawn after the first approval, and pays only after its own', async () => {
    const paidOn = await openAndPay(second);
    await vi.waitFor(() => expect(document.querySelector('.network-via')?.textContent).toBe('via Base Mainnet'));

    expect(sendMessage).toHaveBeenCalledWith({ type: 'GET_PAGE_STATE', tabId: 1, failedNetwork: SKALE_MAINNET });
    expect(document.querySelector('.payment-alert')?.textContent).toContain('You can pay on Base Mainnet instead.');
    expect(document.activeElement).toBe(document.querySelector('.payment-alert'));
    findButton('Pay $0.01 once')!.click();
    expect(paidOn).toEqual([SKALE_MAINNET]);

    await vi.waitFor(() => expect(findButton('Pay $0.01 once')!.disabled).toBe(false), 2_000);
    findButton('Pay $0.01 once')!.click();
    await vi.waitFor(() => expect(paidOn).toEqual([SKALE_MAINNET, BASE_MAINNET]));
  });

  it('names the first one when it was only skipped', async () => {
    await openAndPay({ ...second, refusedNetworks: [] });

    await vi.waitFor(() => expect(document.querySelector('.payment-alert')?.textContent)
      .toBe("SKALE Mainnet can't be used now. You can pay on Base Mainnet instead."));
  });

  it('shows the error instead when it would show the same network', async () => {
    await openAndPay({ refusedNetworks: [SKALE_MAINNET] });
    await vi.waitFor(() => expect(document.querySelector('.payment-status')?.textContent).toBe('Refused'));
  });

  it.each([
    ['the price changed', { price: '20000' }],
    ['another page is open', { pageId: 'doc-2' }],
    ['another article is open', { url: 'https://example.com/b' }],
    ['the page is gone', { detected: false }],
  ])('is not drawn when %s', async (_case, change) => {
    const paidOn = await openAndPay({ ...second, ...change });

    await vi.waitFor(() => expect(document.querySelector('.payment-status')?.textContent)
      .toBe('Refused This page changed. Open Paperwall again to see what you are paying for.'));
    expect(document.querySelector('.network-via')?.textContent).toBe('via SKALE Mainnet');
    expect(findButton('Pay $0.01 once')!.disabled).toBe(true);
    expect(findButton('Reject')!.disabled).toBe(false);
    expect(paidOn).toEqual([SKALE_MAINNET]);
  });
});
