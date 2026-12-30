// @vitest-environment jsdom
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';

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

const NETWORK_NAMES: Record<string, string> = vi.hoisted(() => ({
  'eip155:8453': 'Base Mainnet',
  'eip155:1187947933': 'SKALE Mainnet',
}));

// Mock constants module
vi.mock('../src/shared/constants.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/shared/constants.js')>(),
  getNetwork: vi.fn((caip2: string) => ({ name: NETWORK_NAMES[caip2] ?? 'SKALE Testnet', rpcUrl: '', usdcAddress: '0x', chainId: 1 })),
  isTestnet: vi.fn(() => true),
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
  let onOpenSettings: ReturnType<typeof vi.fn>;

  function findButton(label: string): HTMLButtonElement {
    const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === label);
    if (!button) throw new Error(`button "${label}" not rendered`);
    return button;
  }

  beforeEach(() => {
    document.body.innerHTML = '';
    container = createContainer();
    onComplete = vi.fn();
    onChangeLimits = vi.fn();
    onOpenSettings = vi.fn();
    vi.clearAllMocks();
    vi.mocked(chrome.tabs.query).mockResolvedValue([{ id: 1 }] as chrome.tabs.Tab[]);
  });

  it('warns when an earlier payment may still go through', () => {
    renderPaymentPrompt(container, makePageState({ paymentUnknown: true }), onComplete, onChangeLimits, onOpenSettings);
    expect(container.querySelector('.payment-alert')?.textContent).toContain('may still go through');
  });

  it('sends back what the reader saw when approving', async () => {
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce({ success: false, error: 'x' } as never);
    renderPaymentPrompt(container, makePageState({ pageId: 'doc-1', url: 'https://example.com/a' }), onComplete, onChangeLimits, onOpenSettings);
    Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('once'))?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'SIGN_AND_PAY', tabId: 1, pageId: 'doc-1', url: 'https://example.com/a', price: '10000', network: 'eip155:324705682',
    });
  });

  it.each([
    ['a preference', { order: ['base'], fallback: false }],
    ['the automatic choice', null],
  ])('sends back %s as the page state gave it', async (_name, networkPreference) => {
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce({ success: false, error: 'x' } as never);
    renderPaymentPrompt(container, makePageState({ networkPreference }), onComplete, onChangeLimits, onOpenSettings);
    findButton('Pay $0.01 once').click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const [message] = vi.mocked(chrome.runtime.sendMessage).mock.calls[0] as unknown as [Record<string, unknown>];
    expect(message['networkPreference']).toEqual(networkPreference);
  });

  describe('when another real network needs its own approval', () => {
    const SKALE_MAINNET = 'eip155:1187947933';
    const BASE_MAINNET = 'eip155:8453';
    const REFUSAL = 'The payment on SKALE Mainnet could not be completed, but it may still go through for up to 10 minutes.';
    const INSTEAD = 'You can pay on Base Mainnet instead.';
    const SIGNED = 'An earlier payment for this page may still go through for up to 10 minutes. Check your balance before paying again.';
    const EARLIER = 'An earlier payment for this page may still go through. Check your balance before paying again.';
    const next = { network: BASE_MAINNET, refusedNetworks: [SKALE_MAINNET], canAfford: true };
    const alertText = () => container.querySelector('.payment-alert')?.textContent;
    const status = () => container.querySelector('.payment-status')?.textContent;
    const render = (overrides: Record<string, unknown> = {}, onApprovalNeeded = vi.fn().mockResolvedValue('drawn')) =>
      renderPaymentPrompt(
        container, makePageState({ ...next, ...overrides }), onComplete, onChangeLimits, onOpenSettings, onApprovalNeeded,
      );
    const answer = (response: Record<string, unknown>) =>
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce(response as never);

    it('says which payment was refused and what can be paid', () => {
      render();

      expect(container.querySelector('.payment-alert')?.getAttribute('role')).toBe('alert');
      expect(alertText()).toBe(`${REFUSAL} ${INSTEAD}`);
      expect(container.textContent).not.toContain('not charged');
      expect(findButton('Pay $0.01 once').disabled).toBe(false);
      expect(document.activeElement).toBe(findButton('Pay $0.01 & Auto-approve'));
    });

    it.each([
      ['nothing was signed', { approvedNetwork: SKALE_MAINNET }, `SKALE Mainnet can't be used now. ${INSTEAD}`],
      ['an earlier one was signed', { approvedNetwork: SKALE_MAINNET, realPaymentSigned: true }, `${SIGNED} ${INSTEAD}`],
      ['the only network was tried', { realPaymentSigned: true }, SIGNED],
      ['the outcome is unknown', { realPaymentSigned: true, paymentUnknown: true }, SIGNED],
      ['a limit was reached', { realPaymentSigned: true, autoPayReason: 'Exceeds daily budget' }, `${SIGNED} Auto-pay paused: spending limit reached for this period.`],
      ['the preference allows no network', { realPaymentSigned: true, networkProblem: 'invalid_preference' }, `Your preferred network could not be read. Choose it again in Settings. ${SIGNED}`],
      ['the list names it', { realPaymentSigned: true, refusedNetworks: [SKALE_MAINNET] }, `${REFUSAL} ${INSTEAD}`],
    ])('warns of a signed payment when %s', (_name, overrides, expected) => {
      render({ refusedNetworks: [], ...overrides });
      expect(alertText()).toBe(expected);
    });

    it.each([
      ['the balance is too low', { canAfford: false }],
      ['the balance is not known', { canAfford: undefined }],
      ['only the refused one is left', { network: SKALE_MAINNET }],
    ])('offers no other one when %s', (_name, overrides) => {
      render(overrides);
      expect(alertText()).toBe(REFUSAL);
    });

    it('keeps the warning about an earlier payment and the reached limit', () => {
      render({ paymentUnknown: true });
      expect(alertText()).toBe(`${REFUSAL} ${INSTEAD} ${EARLIER}`);
      render({ autoPayReason: 'Exceeds daily budget' });
      expect(alertText()).toBe(`${REFUSAL} ${INSTEAD} Auto-pay paused: spending limit reached for this period.`);
    });

    it('shows no alert while nothing was refused', () => {
      render({ refusedNetworks: [] });
      expect(container.querySelector('.payment-alert')).toBeNull();
    });

    it('asks again without trusting the site or showing a failure', async () => {
      answer({ success: false, error: 'x', approvalNeeded: true });
      const onApprovalNeeded = vi.fn().mockResolvedValue('drawn');
      render({}, onApprovalNeeded);
      findButton('Pay $0.01 & Auto-approve').click();

      await vi.waitFor(() => expect(onApprovalNeeded).toHaveBeenCalledOnce());
      expect(chrome.runtime.sendMessage).toHaveBeenCalledOnce();
      expect(container.querySelector('.payment-status--error')).toBeNull();
      expect(onComplete).not.toHaveBeenCalled();
    });

    it('blocks the payment when the page changed instead', async () => {
      answer({ success: false, error: SIGNED, approvalNeeded: true });
      render({}, vi.fn().mockResolvedValue('changed'));
      findButton('Pay $0.01 once').click();

      await vi.waitFor(() => expect(status()).toBe(`${SIGNED} This page changed. Open Paperwall again to see what you are paying for.`));
      expect(findButton('Pay $0.01 once').disabled).toBe(true);
      expect(findButton('Pay $0.01 & Auto-approve').disabled).toBe(true);
      expect(findButton('Reject').disabled).toBe(false);
      expect(findButton('Block this site').disabled).toBe(false);
      expect(alertText()).toBe(REFUSAL);
    });

    it.each([
      ['the refusal', {}, REFUSAL],
      ['the refusal and the earlier payment', { paymentUnknown: true }, `${REFUSAL} ${EARLIER}`],
      ['the network that was skipped', { refusedNetworks: [], approvedNetwork: SKALE_MAINNET }, "SKALE Mainnet can't be used now."],
    ])('only stops offering the network after an error, and keeps %s', async (_name, overrides, expected) => {
      vi.useFakeTimers();
      try {
        answer({ success: false, error: 'Refused' });
        render(overrides);
        await vi.advanceTimersByTimeAsync(1_000);
        findButton('Pay $0.01 once').click();
        await vi.advanceTimersByTimeAsync(0);

        expect(status()).toBe('Refused');
        expect(alertText()).toBe(expected);
      } finally {
        vi.useRealTimers();
      }
    });

    describe('drawn by the approval of another one', () => {
      beforeEach(() => { vi.useFakeTimers(); });
      afterEach(() => { vi.useRealTimers(); });

      it('takes no payment for a second, and leaves the focus on the alert', async () => {
        render({ approvedNetwork: SKALE_MAINNET });

        expect(document.activeElement).toBe(container.querySelector('.payment-alert'));
        for (const label of ['Pay $0.01 & Auto-approve', 'Pay $0.01 once']) {
          expect(findButton(label).disabled).toBe(true);
          findButton(label).click();
        }
        await vi.advanceTimersByTimeAsync(999);
        expect(findButton('Pay $0.01 once').disabled).toBe(true);
        expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        expect(findButton('Pay $0.01 & Auto-approve').disabled).toBe(false);
        expect(findButton('Pay $0.01 once').disabled).toBe(false);
        expect(document.activeElement).toBe(container.querySelector('.payment-alert'));
      });

      it('rejects and blocks at once', () => {
        render({ approvedNetwork: SKALE_MAINNET });

        findButton('Block this site').click();
        expect(container.querySelector<HTMLElement>('.payment-block-confirm')!.style.display).toBe('');
        findButton('Reject').click();
        expect(onComplete).toHaveBeenCalledOnce();
      });

      it('stays blocked when no network can be paid', async () => {
        render({
          approvedNetwork: SKALE_MAINNET,
          networkProblem: 'not_accepted',
          networkPreference: { order: ['base'], fallback: false },
        });
        await vi.advanceTimersByTimeAsync(2_000);
        expect(findButton('Pay $0.01 once').disabled).toBe(true);
      });

      it('leaves the focus on the heading when there is nothing to warn about', () => {
        render({ refusedNetworks: [], network: SKALE_MAINNET, approvedNetwork: SKALE_MAINNET });
        expect(document.activeElement).toBe(container.querySelector('h1'));
      });
    });
  });

  describe('after a payment that failed', () => {
    const PAY_BUTTONS = ['Pay $0.01 & Auto-approve', 'Pay $0.01 once'];
    const status = () => container.querySelector<HTMLElement>('.payment-status')!;
    const sent = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.length;

    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it.each([
      ['an answer', () => Promise.resolve({ success: false, error: 'Refused' })],
      ['no answer', () => Promise.reject(new Error('Refused'))],
    ])('with %s, shows the error at once and takes no payment for a second', async (_name, answer) => {
      vi.mocked(chrome.runtime.sendMessage).mockImplementationOnce(answer as never);
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings, vi.fn());
      findButton('Pay $0.01 once').click();
      await vi.advanceTimersByTimeAsync(0);

      expect(status().textContent).toBe('Refused');
      expect(document.activeElement).toBe(status());
      expect(findButton('Reject').disabled).toBe(false);
      expect(findButton('Block this site').disabled).toBe(false);

      await vi.advanceTimersByTimeAsync(999);
      for (const label of PAY_BUTTONS) {
        expect(findButton(label).disabled).toBe(true);
        findButton(label).click();
      }
      expect(sent()).toBe(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(PAY_BUTTONS.map((label) => findButton(label).disabled)).toEqual([false, false]);
      expect(document.activeElement).toBe(status());

      vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce({ success: false, error: 'Refused' } as never);
      findButton('Pay $0.01 once').click();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent()).toBe(2);
    });
  });

  describe('no network to pay on', () => {
    const notAccepted = {
      networkProblem: 'not_accepted',
      networkPreference: { order: ['base'], fallback: false },
    };

    function renderProblem(overrides: Record<string, unknown> = {}): void {
      renderPaymentPrompt(
        container, makePageState({ ...notAccepted, ...overrides }), onComplete, onChangeLimits, onOpenSettings,
      );
    }

    it('names the preferred network the site does not accept', () => {
      renderProblem();

      const alert = container.querySelector('.payment-alert');
      expect(alert?.getAttribute('role')).toBe('alert');
      expect(alert?.textContent).toBe("This site doesn't accept Base, your preferred network.");
      expect(container.querySelector('.network-via')).toBeNull();
    });

    it('asks to choose again when the preference could not be read', () => {
      renderProblem({ networkProblem: 'invalid_preference', networkPreference: null });

      expect(container.querySelector('.payment-alert')?.textContent)
        .toBe('Your preferred network could not be read. Choose it again in Settings.');
    });

    it('disables both payments and focuses the way to Settings', () => {
      renderProblem();

      expect(findButton('Pay $0.01 & Auto-approve').disabled).toBe(true);
      expect(findButton('Pay $0.01 once').disabled).toBe(true);
      expect(document.activeElement).toBe(findButton('Open Settings'));

      findButton('Open Settings').click();
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
      expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    });

    it.each([
      ['a reached limit', { autoPayReason: 'Exceeds daily budget' }],
      ['a price increase', { autoPayReason: 'Exceeds max amount' }],
      ['an unknown payment', { paymentUnknown: true }],
    ])('shows the network problem instead of %s', (_name, overrides) => {
      renderProblem(overrides);

      expect(container.querySelectorAll('.payment-alert')).toHaveLength(1);
      expect(container.querySelector('.payment-alert')?.textContent).toContain("doesn't accept Base");
      expect(findButton('Pay $0.01 & Auto-approve').disabled).toBe(true);
      expect(findButton('Pay $0.01 once').disabled).toBe(true);
    });

    it('still rejects and blocks', async () => {
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce({ success: true } as never);
      renderProblem();

      findButton('Reject').click();
      expect(onComplete).toHaveBeenCalledTimes(1);

      findButton('Block this site').click();
      findButton('Yes, block').click();
      await vi.waitFor(() => expect(onComplete).toHaveBeenCalledTimes(2));
      expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
        type: 'AUTO_PAY_ADD_DENYLIST', origin: 'https://example.com',
      });
    });

    it('offers no way to Settings when the page can be paid', () => {
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

      expect(container.textContent).not.toContain('Open Settings');
      expect(container.querySelector('.network-via')).not.toBeNull();
    });
  });

  describe('3-button rendering', () => {
    it('renders auto-approve, pay once, reject, and block buttons', () => {
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

      const buttons = container.querySelectorAll('button');
      const texts = Array.from(buttons).map((b) => b.textContent);

      expect(texts.some((t) => t?.includes('Auto-approve'))).toBe(true);
      expect(texts.some((t) => t?.includes('once'))).toBe(true);
      expect(texts).toContain('Reject');
      expect(texts).toContain('Block this site');
    });

    it('renders in vertical stack layout', () => {
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

      const stack = container.querySelector('.payment-buttons-stack');
      expect(stack).not.toBeNull();
    });

    it('displays site origin and formatted price', () => {
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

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

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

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

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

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
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

      (container.querySelector('.btn-secondary') as HTMLButtonElement).click();

      await vi.waitFor(() => {
        expect(container.querySelector('.payment-status')?.textContent).toBe(expected);
      });
    });
  });

  describe('block flow with confirmation', () => {
    it('shows confirmation dialog when block is clicked', () => {
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

      const blockLink = container.querySelector('.btn-link--danger') as HTMLButtonElement;
      blockLink.click();

      const confirm = container.querySelector('.payment-block-confirm') as HTMLElement;
      expect(confirm.style.display).toBe('');
      expect(confirm.textContent).toContain('Block');
    });

    it('sends ADD_DENYLIST and calls onComplete on confirm', async () => {
      vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true });

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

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
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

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

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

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

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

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

      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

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
      renderPaymentPrompt(container, makePageState(), onComplete, onChangeLimits, onOpenSettings);

      const rejectLink = container.querySelector('.btn-link:not(.btn-link--danger)') as HTMLButtonElement;
      rejectLink.click();

      expect(onComplete).toHaveBeenCalled();
    });
  });
});
