// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderSettings } from '../screens/settings.js';
import { loadHistoryCache } from '../history-cache.js';
import {
  container,
  handlers,
  setupSettingsHistoryHarness,
  flush,
  deferred,
  clickButton,
  historySwitch,
  switchRow,
  toggleError,
  toggleStatus,
  expectSwitchHiddenWithLoadError,
  sentOfType,
} from './helpers/settings-history-harness.js';

// Edge cases (in-flight requests, unreachable service worker, empty
// responses, keyboard focus) live in settings-history-edge-cases.test.ts.

describe('renderSettings payment history section', () => {
  setupSettingsHistoryHarness();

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

  it('places the history section before About', () => {
    renderSettings(container, '0xABC');

    const sections = Array.from(container.querySelectorAll('section')).map((s) => s.className);
    expect(sections).toEqual([
      'settings-address-section',
      'settings-actions-section',
      'settings-network-section',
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
});
