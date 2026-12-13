// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderSettings } from '../screens/settings.js';
import { clearHistoryCache, loadHistoryCache } from '../history-cache.js';

describe('renderSettings payment history section', () => {
  type Handler = (message: Record<string, unknown>) => unknown;

  let container: HTMLElement;
  let sent: Array<Record<string, unknown>>;
  let handlers: Record<string, Handler>;

  function flush(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function sentOfType(type: string): Array<Record<string, unknown>> {
    return sent.filter((message) => message['type'] === type);
  }

  function historySwitch(): HTMLButtonElement {
    const el = container.querySelector<HTMLButtonElement>('.settings-history-switch');
    if (!el) throw new Error('history switch not rendered');
    return el;
  }

  function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((res) => { resolve = res; });
    return { promise, resolve };
  }

  function confirmButton(): HTMLButtonElement {
    const el = container.querySelector<HTMLButtonElement>('.settings-history-confirm-btn');
    if (!el) throw new Error('confirm button not rendered');
    return el;
  }

  function toggleError(): string {
    return container.querySelector('.settings-history-error')?.textContent ?? '';
  }

  function toggleStatus(): string {
    return container.querySelector('.settings-history-section > .settings-history-status')?.textContent ?? '';
  }

  function switchRow(): HTMLElement {
    const el = container.querySelector<HTMLElement>('.settings-history-toggle');
    if (!el) throw new Error('history switch row not rendered');
    return el;
  }

  // A switch without aria-checked is invalid ARIA, so a failed load hides the whole row
  function expectSwitchHiddenWithLoadError(): void {
    expect(switchRow().hidden).toBe(true);
    expect(switchRow().contains(historySwitch())).toBe(true);
    expect(historySwitch().hasAttribute('aria-checked')).toBe(false);
    expect(historySwitch().hasAttribute('aria-busy')).toBe(false);
    expect(toggleError()).toBe('Could not load history settings.');
    expect(toggleStatus()).toBe('');
  }

  function clearError(): string {
    return container.querySelector('.settings-history-section .warning-panel .field-error')?.textContent ?? '';
  }

  function findButton(label: string): HTMLButtonElement {
    const button = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === label,
    );
    if (!button) throw new Error(`button "${label}" not rendered`);
    return button;
  }

  function clickButton(label: string): void {
    findButton(label).click();
  }

  // Chrome drops focus from a focused button when it becomes disabled; jsdom does not
  function blurWhenDisabled(button: HTMLButtonElement): void {
    const disabled = Object.getOwnPropertyDescriptor(HTMLButtonElement.prototype, 'disabled');
    Object.defineProperty(button, 'disabled', {
      configurable: true,
      get(): boolean {
        return disabled?.get?.call(button) === true;
      },
      set(value: boolean): void {
        disabled?.set?.call(button, value);
        if (value) button.blur();
      },
    });
  }

  beforeEach(() => {
    container = document.createElement('div');
    sent = [];
    handlers = {
      GET_HISTORY_SETTINGS: () => ({ success: true, recordingEnabled: true }),
      SET_HISTORY_RECORDING: (message) => ({ success: true, recordingEnabled: message['enabled'] }),
      CLEAR_HISTORY: () => ({ success: true }),
      GET_HISTORY: () => ({ success: true, records: [] }),
    };
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(async (message: Record<string, unknown>) => {
          sent.push(message);
          const handler = handlers[message['type'] as string];
          return handler ? handler(message) : { success: false, error: 'unexpected message' };
        }),
        id: 'test-id',
        getManifest: vi.fn(() => ({ version: '0.1.0', name: 'Paperwall' })),
        getURL: vi.fn((p: string) => `chrome-extension://test-id/${p}`),
      },
      storage: { local: { get: vi.fn(), set: vi.fn() }, session: { get: vi.fn(), set: vi.fn() } },
      tabs: { sendMessage: vi.fn(), create: vi.fn() },
      action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
    });
    clearHistoryCache();
  });

  afterEach(() => {
    container.remove();
  });

  it('renders the Payment History section with the scope of the controls', () => {
    renderSettings(container, '0xABC');

    const section = container.querySelector('.settings-history-section');
    expect(section?.querySelector('.settings-section-heading')?.textContent).toBe('Payment History');
    const text = section?.textContent ?? '';
    expect(text).toContain('public blockchain records');
    expect(text).toContain('payment facilitator');
    expect(text).toContain('spending counters');
    expect(text).toContain('already in progress');
    expect(text).toContain('The Home, History and Stats tabs are built from it.');
  });

  it('places the history section between the wallet actions and About', () => {
    renderSettings(container, '0xABC');

    const sections = Array.from(container.querySelectorAll('section')).map((s) => s.className);
    expect(sections).toEqual([
      'settings-address-section',
      'settings-actions-section',
      'settings-history-section',
      'settings-about-section',
    ]);
  });

  it('shows the switch on when recording is enabled', async () => {
    renderSettings(container, '0xABC');
    await flush();

    expect(sentOfType('GET_HISTORY_SETTINGS')).toHaveLength(1);
    expect(switchRow().hidden).toBe(false);
    expect(historySwitch().getAttribute('aria-checked')).toBe('true');
    expect(historySwitch().disabled).toBe(false);
  });

  it('shows the switch off when recording is disabled', async () => {
    handlers['GET_HISTORY_SETTINGS'] = () => ({ success: true, recordingEnabled: false });

    renderSettings(container, '0xABC');
    await flush();

    expect(historySwitch().getAttribute('aria-checked')).toBe('false');
    expect(container.textContent).toContain('Recording is off');
  });

  it('hides the switch and shows the error when the setting cannot be loaded', async () => {
    handlers['GET_HISTORY_SETTINGS'] = () => ({ success: false, error: 'Unauthorized sender' });

    renderSettings(container, '0xABC');
    await flush();

    expectSwitchHiddenWithLoadError();
  });

  it('does not show the switch as on or off before the setting loads', async () => {
    const load = deferred<unknown>();
    handlers['GET_HISTORY_SETTINGS'] = () => load.promise;

    renderSettings(container, '0xABC');
    await flush();

    expect(switchRow().hidden).toBe(false);
    expect(historySwitch().hasAttribute('aria-checked')).toBe(false);
    expect(historySwitch().getAttribute('aria-busy')).toBe('true');
    expect(historySwitch().disabled).toBe(true);
    expect(toggleStatus()).toBe('');

    load.resolve({ success: true, recordingEnabled: true });
    await flush();

    expect(historySwitch().getAttribute('aria-checked')).toBe('true');
    expect(historySwitch().hasAttribute('aria-busy')).toBe(false);
    expect(historySwitch().disabled).toBe(false);
  });

  it('turns recording off when the switch is clicked', async () => {
    renderSettings(container, '0xABC');
    await flush();

    historySwitch().click();
    await flush();

    expect(sentOfType('SET_HISTORY_RECORDING')).toEqual([
      { type: 'SET_HISTORY_RECORDING', enabled: false },
    ]);
    expect(historySwitch().getAttribute('aria-checked')).toBe('false');
    expect(historySwitch().disabled).toBe(false);
  });

  it('keeps the switch state and shows the error when the update fails', async () => {
    handlers['SET_HISTORY_RECORDING'] = () => ({ success: false, error: 'Unauthorized sender' });
    renderSettings(container, '0xABC');
    await flush();

    historySwitch().click();
    await flush();

    expect(historySwitch().getAttribute('aria-checked')).toBe('true');
    expect(container.querySelector('.settings-history-error')?.textContent).toBe('Unauthorized sender');
  });

  it('clears the update error when a retry succeeds', async () => {
    let attempts = 0;
    handlers['SET_HISTORY_RECORDING'] = (message) => {
      attempts += 1;
      return attempts === 1
        ? { success: false, error: 'Unauthorized sender' }
        : { success: true, recordingEnabled: message['enabled'] };
    };
    renderSettings(container, '0xABC');
    await flush();

    historySwitch().click();
    await flush();
    expect(toggleError()).toBe('Unauthorized sender');

    historySwitch().click();
    await flush();

    expect(toggleError()).toBe('');
    expect(historySwitch().getAttribute('aria-checked')).toBe('false');
  });

  it('asks for confirmation before clearing', () => {
    renderSettings(container, '0xABC');

    clickButton('Clear Payment History');

    const panel = container.querySelector('.settings-history-section .warning-panel');
    expect(panel?.textContent).toContain('Clear payment history?');
    expect(panel?.textContent).toContain('The Home, History and Stats tabs will start empty.');
    expect(sentOfType('CLEAR_HISTORY')).toHaveLength(0);
  });

  it('closes the confirmation on Cancel without clearing', () => {
    renderSettings(container, '0xABC');

    clickButton('Clear Payment History');
    clickButton('Cancel');

    expect(container.querySelector('.settings-history-section .warning-panel')).toBeNull();
    expect(sentOfType('CLEAR_HISTORY')).toHaveLength(0);
  });

  it('clears history, refreshes the popup cache and notifies the caller on confirm', async () => {
    await loadHistoryCache();
    const onHistoryCleared = vi.fn();
    renderSettings(container, '0xABC', { onHistoryCleared });

    clickButton('Clear Payment History');
    clickButton('Clear History');
    await flush();

    expect(sentOfType('CLEAR_HISTORY')).toEqual([{ type: 'CLEAR_HISTORY' }]);
    expect(onHistoryCleared).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Payment history cleared.');

    await loadHistoryCache();
    expect(sentOfType('GET_HISTORY')).toHaveLength(2);
  });

  it('shows the error and keeps the confirmation when clearing fails', async () => {
    handlers['CLEAR_HISTORY'] = () => ({ success: false, error: 'Unauthorized sender' });
    const onHistoryCleared = vi.fn();
    renderSettings(container, '0xABC', { onHistoryCleared });

    clickButton('Clear Payment History');
    clickButton('Clear History');
    await flush();

    const confirmBtn = container.querySelector<HTMLButtonElement>('.settings-history-confirm-btn');
    expect(confirmBtn?.disabled).toBe(false);
    expect(container.querySelector('.settings-history-section .warning-panel')?.textContent).toContain('Unauthorized sender');
    expect(onHistoryCleared).not.toHaveBeenCalled();
  });

  describe('while a request is in flight', () => {
    it('keeps the switch state and disables it until the update answers', async () => {
      const update = deferred<unknown>();
      handlers['SET_HISTORY_RECORDING'] = () => update.promise;
      renderSettings(container, '0xABC');
      await flush();

      historySwitch().click();
      await flush();

      expect(historySwitch().getAttribute('aria-checked')).toBe('true');
      expect(historySwitch().disabled).toBe(true);
      expect(toggleStatus()).toBe('New payments are saved to your history.');

      update.resolve({ success: true, recordingEnabled: false });
      await flush();

      expect(historySwitch().getAttribute('aria-checked')).toBe('false');
      expect(historySwitch().disabled).toBe(false);
      expect(toggleStatus()).toBe('Recording is off. New payments are not saved to your history.');
    });

    it('disables the confirm button until the clear answers', async () => {
      const clear = deferred<unknown>();
      handlers['CLEAR_HISTORY'] = () => clear.promise;
      const onHistoryCleared = vi.fn();
      renderSettings(container, '0xABC', { onHistoryCleared });

      clickButton('Clear Payment History');
      clickButton('Clear History');
      await flush();

      expect(confirmButton().disabled).toBe(true);
      expect(confirmButton().textContent).toBe('Clearing…');
      expect(findButton('Cancel').disabled).toBe(true);
      expect(findButton('Clear Payment History').disabled).toBe(true);
      expect(onHistoryCleared).not.toHaveBeenCalled();

      clear.resolve({ success: true });
      await flush();

      expect(onHistoryCleared).toHaveBeenCalledTimes(1);
      expect(container.textContent).toContain('Payment history cleared.');
      expect(findButton('Clear Payment History').disabled).toBe(false);
    });

    it('ignores Cancel and Clear Payment History until the clear answers', async () => {
      const clear = deferred<unknown>();
      handlers['CLEAR_HISTORY'] = () => clear.promise;
      renderSettings(container, '0xABC');

      clickButton('Clear Payment History');
      clickButton('Clear History');
      await flush();
      const panel = container.querySelector('.settings-history-section .warning-panel');

      clickButton('Cancel');
      clickButton('Clear Payment History');

      expect(container.querySelector('.settings-history-section .warning-panel')).toBe(panel);
      expect(confirmButton().textContent).toBe('Clearing…');

      clear.resolve({ success: false, error: 'Disk full' });
      await flush();

      expect(clearError()).toBe('Disk full');
      expect(findButton('Cancel').disabled).toBe(false);
      expect(findButton('Clear Payment History').disabled).toBe(false);
    });

    it('clears the previous clear error while the retry is in flight', async () => {
      const retry = deferred<unknown>();
      let attempts = 0;
      handlers['CLEAR_HISTORY'] = () => {
        attempts += 1;
        return attempts === 1 ? { success: false, error: 'Disk full' } : retry.promise;
      };
      renderSettings(container, '0xABC');

      clickButton('Clear Payment History');
      clickButton('Clear History');
      await flush();
      expect(clearError()).toBe('Disk full');

      clickButton('Clear History');
      await flush();

      expect(confirmButton().textContent).toBe('Clearing…');
      expect(clearError()).toBe('');

      retry.resolve({ success: true });
      await flush();
      expect(container.textContent).toContain('Payment history cleared.');
    });
  });

  describe('when the service worker cannot be reached', () => {
    const unreachable = (): never => {
      throw new Error('Could not establish connection');
    };

    it('hides the switch and shows the load error', async () => {
      handlers['GET_HISTORY_SETTINGS'] = unreachable;

      renderSettings(container, '0xABC');
      await flush();

      expectSwitchHiddenWithLoadError();
    });

    it('keeps the switch state, re-enables it and shows the update error', async () => {
      handlers['SET_HISTORY_RECORDING'] = unreachable;
      renderSettings(container, '0xABC');
      await flush();

      historySwitch().click();
      await flush();

      expect(toggleError()).toBe('Could not update history settings.');
      expect(historySwitch().getAttribute('aria-checked')).toBe('true');
      expect(historySwitch().disabled).toBe(false);
    });

    it('keeps the confirmation, re-enables it and shows the clear error', async () => {
      handlers['CLEAR_HISTORY'] = unreachable;
      const onHistoryCleared = vi.fn();
      renderSettings(container, '0xABC', { onHistoryCleared });

      clickButton('Clear Payment History');
      clickButton('Clear History');
      await flush();

      expect(clearError()).toBe('Could not clear payment history.');
      expect(confirmButton().disabled).toBe(false);
      expect(confirmButton().textContent).toBe('Clear History');
      expect(findButton('Cancel').disabled).toBe(false);
      expect(findButton('Clear Payment History').disabled).toBe(false);
      expect(onHistoryCleared).not.toHaveBeenCalled();
    });
  });

  describe('when a response has no usable fields', () => {
    it('treats a load response without recordingEnabled as a failure', async () => {
      handlers['GET_HISTORY_SETTINGS'] = () => ({ success: true });

      renderSettings(container, '0xABC');
      await flush();

      expectSwitchHiddenWithLoadError();
    });

    it('shows the default update error when the failure has no message', async () => {
      handlers['SET_HISTORY_RECORDING'] = () => ({ success: false });
      renderSettings(container, '0xABC');
      await flush();

      historySwitch().click();
      await flush();

      expect(toggleError()).toBe('Could not update history settings.');
      expect(historySwitch().getAttribute('aria-checked')).toBe('true');
    });

    it('shows the default clear error when the failure has no message', async () => {
      handlers['CLEAR_HISTORY'] = () => ({ success: false });
      renderSettings(container, '0xABC');

      clickButton('Clear Payment History');
      clickButton('Clear History');
      await flush();

      expect(clearError()).toBe('Could not clear payment history.');
    });
  });

  describe('keyboard focus', () => {
    it('gives focus back to the switch after the update answers', async () => {
      const update = deferred<unknown>();
      handlers['SET_HISTORY_RECORDING'] = () => update.promise;
      document.body.appendChild(container);
      renderSettings(container, '0xABC');
      await flush();

      blurWhenDisabled(historySwitch());
      historySwitch().focus();
      historySwitch().click();
      await flush();
      expect(document.activeElement).not.toBe(historySwitch());

      update.resolve({ success: false, error: 'Unauthorized sender' });
      await flush();

      expect(document.activeElement).toBe(historySwitch());
    });

    it('does not move focus to the switch when it did not have it', async () => {
      document.body.appendChild(container);
      renderSettings(container, '0xABC');
      await flush();

      historySwitch().click();
      await flush();

      expect(historySwitch().disabled).toBe(false);
      expect(document.activeElement).toBe(document.body);
    });

    it('gives focus back to Clear History after the clear fails', async () => {
      const clear = deferred<unknown>();
      handlers['CLEAR_HISTORY'] = () => clear.promise;
      document.body.appendChild(container);
      renderSettings(container, '0xABC');

      clickButton('Clear Payment History');
      blurWhenDisabled(confirmButton());
      confirmButton().focus();
      confirmButton().click();
      await flush();
      expect(document.activeElement).not.toBe(confirmButton());

      clear.resolve({ success: false, error: 'Disk full' });
      await flush();

      expect(clearError()).toBe('Disk full');
      expect(document.activeElement).toBe(confirmButton());
    });

    it('does not move focus to Clear History when it did not have it', async () => {
      handlers['CLEAR_HISTORY'] = () => ({ success: false, error: 'Disk full' });
      document.body.appendChild(container);
      renderSettings(container, '0xABC');

      clickButton('Clear Payment History');
      confirmButton().click();
      await flush();

      expect(clearError()).toBe('Disk full');
      expect(document.activeElement).toBe(document.body);
    });

    it('moves focus to the cleared message after a successful clear', async () => {
      document.body.appendChild(container);
      renderSettings(container, '0xABC');

      clickButton('Clear Payment History');
      confirmButton().focus();
      confirmButton().click();
      await flush();

      const done = document.activeElement;
      expect(done?.textContent).toBe('Payment history cleared.');
      expect(done?.getAttribute('tabindex')).toBe('-1');
      expect(container.contains(done)).toBe(true);
    });
  });
});
