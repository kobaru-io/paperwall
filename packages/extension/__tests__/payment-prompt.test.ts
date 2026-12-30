// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ── DOM + Chrome Mocks ──────────────────────────────────────────────

vi.stubGlobal('chrome', {
  runtime: {
    sendMessage: vi.fn(),
    getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
  },
  tabs: {
    query: vi.fn().mockResolvedValue([{ id: 1 }]),
  },
  storage: {
    local: {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockResolvedValue(undefined),
    },
  },
});

// Mock constants module
vi.mock('../src/shared/constants.js', () => ({
  getNetwork: vi.fn((caip2: string) => ({ name: caip2 === 'eip155:8453' ? 'Base Mainnet' : 'SKALE Testnet', rpcUrl: '', usdcAddress: '0x', chainId: 1 })),
  isTestnet: vi.fn(() => true),
  getAllNetworks: vi.fn(() => new Map()),
}));

import { renderPaymentPrompt } from '../src/popup/screens/payment.js';

// ── Helpers ──────────────────────────────────────────────────────

function createContainer(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

function makePageState(overrides: Record<string, unknown> = {}) {
  return {
    origin: 'https://example.com',
    price: '10000',
    network: 'eip155:324705682',
    facilitatorUrl: 'https://gateway.kobaru.io',
    ...overrides,
  };
}

// ── Tests ────────────────────────────────────────────────────────

describe('renderPaymentPrompt', () => {
  let container: HTMLElement;
  let onComplete: ReturnType<typeof vi.fn>;
  let onChangeLimits: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = '';
    container = createContainer();
    onComplete = vi.fn();
    onChangeLimits = vi.fn();
    vi.clearAllMocks();
    vi.mocked(chrome.tabs.query).mockResolvedValue([{ id: 1 }] as chrome.tabs.Tab[]);
  });

  it('warns when an earlier payment may still go through', () => {
    renderPaymentPrompt(container, makePageState({ paymentUnknown: true }), onComplete, onChangeLimits);
    expect(container.querySelector('.payment-alert')?.textContent).toContain('may still go through');
  });

  it('sends back what the reader saw when approving', async () => {
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce({ success: false, error: 'x' } as never);
    renderPaymentPrompt(container, makePageState({ pageId: 'doc-1', url: 'https://example.com/a' }), onComplete, onChangeLimits);
    Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('once'))?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'SIGN_AND_PAY', tabId: 1, pageId: 'doc-1', url: 'https://example.com/a', price: '10000', network: 'eip155:324705682',
    });
  });

  describe('3-button rendering', () => {
    it('renders auto-approve, pay once, reject, and block buttons', () => {
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      const buttons = container.querySelectorAll('button');
      const texts = Array.from(buttons).map((b) => b.textContent);

      expect(texts.some((t) => t?.includes('Auto-approve'))).toBe(true);
      expect(texts.some((t) => t?.includes('once'))).toBe(true);
      expect(texts).toContain('Reject');
      expect(texts).toContain('Block this site');
    });

    it('renders in vertical stack layout', () => {
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      const stack = container.querySelector('.payment-buttons-stack');
      expect(stack).not.toBeNull();
    });

    it('displays site origin and formatted price', () => {
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      expect(container.textContent).toContain('https://example.com');
      expect(container.textContent).toContain('$0.01 USDC');
    });
  });

  describe('auto-approve flow', () => {
    it('sends SIGN_AND_PAY then AUTO_PAY_TRUST_SITE on success', async () => {
      vi.mocked(chrome.runtime.sendMessage)
        .mockResolvedValueOnce({ success: true, transaction: '0xabc123' }) // SIGN_AND_PAY
        .mockResolvedValueOnce({ success: true }) // AUTO_PAY_TRUST_SITE
        .mockResolvedValueOnce({ success: true, rules: { explainerDismissed: true } }); // GET_AUTO_PAY_RULES

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      const autoApproveBtn = container.querySelector('.btn-primary') as HTMLButtonElement;
      autoApproveBtn.click();

      // Wait for async handlers
      await vi.waitFor(() => {
        expect(vi.mocked(chrome.runtime.sendMessage)).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'SIGN_AND_PAY' }),
        );
      });

      await vi.waitFor(() => {
        expect(vi.mocked(chrome.runtime.sendMessage)).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'AUTO_PAY_TRUST_SITE',
            origin: 'https://example.com',
            maxAmountRaw: '10000',
          }),
        );
      });
    });
  });

  describe('pay once flow', () => {
    it('sends only SIGN_AND_PAY without trusting site', async () => {
      vi.mocked(chrome.runtime.sendMessage)
        .mockResolvedValueOnce({ success: true, transaction: '0xabc' });

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      const payOnceBtn = container.querySelector('.btn-secondary') as HTMLButtonElement;
      payOnceBtn.click();

      await vi.waitFor(() => {
        expect(vi.mocked(chrome.runtime.sendMessage)).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'SIGN_AND_PAY' }),
        );
      });

      // Should NOT call AUTO_PAY_TRUST_SITE
      expect(vi.mocked(chrome.runtime.sendMessage)).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'AUTO_PAY_TRUST_SITE' }),
      );
    });
  });

  describe('message after paying', () => {
    const HASH = `0x${'ab'.repeat(32)}`;

    it.each([
      ['names the network used, not the one shown', { network: 'eip155:8453' },
        'Payment sent on Base Mainnet. The page is unlocked.'],
      ['names the network next to the transaction', { network: 'eip155:8453', transaction: HASH },
        'Payment successful on Base Mainnet: 0xabababab...ababab'],
      ['leaves out a network that was not reported', {}, 'Payment sent. The page is unlocked.'],
      ['leaves it out next to the transaction too', { transaction: HASH }, 'Payment successful: 0xabababab...ababab'],
    ])('%s', async (_name, result, expected) => {
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce({ success: true, ...result } as never);
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      (container.querySelector('.btn-secondary') as HTMLButtonElement).click();

      await vi.waitFor(() => {
        expect(container.querySelector('.payment-status')?.textContent).toBe(expected);
      });
    });
  });

  describe('block flow with confirmation', () => {
    it('shows confirmation dialog when block is clicked', () => {
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      const blockLink = container.querySelector('.btn-link--danger') as HTMLButtonElement;
      blockLink.click();

      const confirm = container.querySelector('.payment-block-confirm') as HTMLElement;
      expect(confirm.style.display).toBe('');
      expect(confirm.textContent).toContain('Block');
    });

    it('sends ADD_DENYLIST and calls onComplete on confirm', async () => {
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true });

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      // Click block link
      const blockLink = container.querySelector('.btn-link--danger') as HTMLButtonElement;
      blockLink.click();

      // Click confirm
      const confirmBtn = container.querySelector('.btn-danger') as HTMLButtonElement;
      confirmBtn.click();

      await vi.waitFor(() => {
        expect(vi.mocked(chrome.runtime.sendMessage)).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'AUTO_PAY_ADD_DENYLIST',
            origin: 'https://example.com',
          }),
        );
      });

      await vi.waitFor(() => {
        expect(onComplete).toHaveBeenCalled();
      });
    });

    it('hides confirmation on cancel', () => {
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      const blockLink = container.querySelector('.btn-link--danger') as HTMLButtonElement;
      blockLink.click();

      const cancelBtn = container.querySelectorAll('.payment-block-confirm button')[1] as HTMLButtonElement;
      cancelBtn.click();

      const confirm = container.querySelector('.payment-block-confirm') as HTMLElement;
      expect(confirm.style.display).toBe('none');
    });
  });

  describe('budget-exceeded variant', () => {
    it('shows yellow alert banner for budget exceeded', () => {
      renderPaymentPrompt(
        container,
        makePageState({ autoPayReason: 'Site monthly budget exceeded' }),
        onComplete,
        onChangeLimits,
      );

      const alert = container.querySelector('.payment-alert');
      expect(alert).not.toBeNull();
      expect(alert!.textContent).toContain('spending limit');
    });

    it('offers a single payment or the limits, since approving the site raises no limit', () => {
      renderPaymentPrompt(
        container,
        makePageState({ autoPayReason: 'Global daily budget exceeded' }),
        onComplete,
        onChangeLimits,
      );

      const buttons = [...container.querySelectorAll<HTMLButtonElement>('.payment-buttons-stack > .btn')];
      expect(buttons.map((b) => b.textContent)).toEqual(['Pay $0.01 once', 'Change limits']);
      expect(document.activeElement).toBe(buttons[0]);

      buttons[1]!.click();
      expect(onChangeLimits).toHaveBeenCalledOnce();
      expect(onComplete).not.toHaveBeenCalled();
    });
  });

  describe('price-increased variant', () => {
    it('shows alert for price increase', () => {
      renderPaymentPrompt(
        container,
        makePageState({ autoPayReason: 'Price exceeds max amount (50000)' }),
        onComplete,
        onChangeLimits,
      );

      const alert = container.querySelector('.payment-alert');
      expect(alert).not.toBeNull();
      expect(alert!.textContent).toContain('price exceeds');
    });

    it('shows "Update Limit" button text', () => {
      renderPaymentPrompt(
        container,
        makePageState({ autoPayReason: 'Price exceeds max amount (50000)' }),
        onComplete,
        onChangeLimits,
      );

      const primary = container.querySelector('.btn-primary') as HTMLButtonElement;
      expect(primary.textContent).toContain('Update Limit');
    });
  });

  describe('explainer overlay', () => {
    it('shows explainer on first auto-approve when not dismissed', async () => {
      vi.mocked(chrome.runtime.sendMessage)
        .mockResolvedValueOnce({ success: true, transaction: '0xabc' }) // SIGN_AND_PAY
        .mockResolvedValueOnce({ success: true }) // AUTO_PAY_TRUST_SITE
        .mockResolvedValueOnce({
          success: true,
          rules: { explainerDismissed: false },
        }); // GET_AUTO_PAY_RULES

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      const autoApproveBtn = container.querySelector('.btn-primary') as HTMLButtonElement;
      autoApproveBtn.click();

      await vi.waitFor(() => {
        const overlay = container.querySelector('.explainer-overlay');
        expect(overlay).not.toBeNull();
      });
    });

    it('does NOT show explainer when already dismissed', async () => {
      vi.mocked(chrome.runtime.sendMessage)
        .mockResolvedValueOnce({ success: true, transaction: '0xabc' })
        .mockResolvedValueOnce({ success: true })
        .mockResolvedValueOnce({
          success: true,
          rules: { explainerDismissed: true },
        });

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      const autoApproveBtn = container.querySelector('.btn-primary') as HTMLButtonElement;
      autoApproveBtn.click();

      await vi.waitFor(() => {
        expect(vi.mocked(chrome.runtime.sendMessage)).toHaveBeenCalledTimes(3);
      });

      const overlay = container.querySelector('.explainer-overlay');
      expect(overlay).toBeNull();
    });
  });

  describe('button states during processing', () => {
    it('disables all buttons during payment', async () => {
      // Never resolve to keep buttons disabled
      vi.mocked(chrome.runtime.sendMessage).mockReturnValue(new Promise(() => {}));

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      const autoApproveBtn = container.querySelector('.btn-primary') as HTMLButtonElement;
      autoApproveBtn.click();

      // Use setTimeout to let the event handler execute
      await new Promise((r) => setTimeout(r, 10));

      const buttons = container.querySelectorAll('button');
      const disabledCount = Array.from(buttons).filter((b) => b.disabled).length;
      expect(disabledCount).toBeGreaterThanOrEqual(3);
    });
  });

  describe('reject', () => {
    it('calls onComplete on reject', () => {
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits);

      const rejectLink = container.querySelector('.btn-link:not(.btn-link--danger)') as HTMLButtonElement;
      rejectLink.click();

      expect(onComplete).toHaveBeenCalled();
    });
  });
});
