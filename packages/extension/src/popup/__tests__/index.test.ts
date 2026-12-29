// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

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
