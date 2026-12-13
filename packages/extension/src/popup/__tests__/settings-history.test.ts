// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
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

  function clickButton(label: string): void {
    const button = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === label,
    );
    if (!button) throw new Error(`button "${label}" not rendered`);
    button.click();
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

  it('renders the Payment History section with the scope of the controls', () => {
    renderSettings(container, '0xABC');

    const section = container.querySelector('.settings-history-section');
    expect(section?.querySelector('.settings-section-heading')?.textContent).toBe('Payment History');
    const text = section?.textContent ?? '';
    expect(text).toContain('public blockchain records');
    expect(text).toContain('payment facilitator');
    expect(text).toContain('spending counters');
    expect(text).toContain('already in progress');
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

  it('keeps the switch disabled when the setting cannot be loaded', async () => {
    handlers['GET_HISTORY_SETTINGS'] = () => ({ success: false, error: 'Unauthorized sender' });

    renderSettings(container, '0xABC');
    await flush();

    expect(historySwitch().disabled).toBe(true);
    expect(container.textContent).toContain('Could not load history settings.');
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

  it('asks for confirmation before clearing', () => {
    renderSettings(container, '0xABC');

    clickButton('Clear Payment History');

    const panel = container.querySelector('.settings-history-section .warning-panel');
    expect(panel?.textContent).toContain('Clear payment history?');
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
});
