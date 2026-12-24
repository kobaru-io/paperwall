// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderSettings } from '../screens/settings.js';
import {
  container,
  handlers,
  setupSettingsHistoryHarness,
  flush,
  deferred,
  findButton,
  clickButton,
  historySwitch,
  toggleError,
  toggleStatus,
  clearError,
  confirmButton,
  blurWhenDisabled,
  expectSwitchHiddenWithLoadError,
} from './helpers/settings-history-harness.js';

describe('renderSettings payment history section', () => {
  setupSettingsHistoryHarness();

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

    it('moves focus to Cancel when the confirmation opens', () => {
    document.body.appendChild(container);
    renderSettings(container, '0xABC');

    clickButton('Clear Payment History');

    expect(document.activeElement).toBe(findButton('Cancel'));
  });

  it('gives focus back to Clear Payment History on Cancel', () => {
    document.body.appendChild(container);
    renderSettings(container, '0xABC');

    clickButton('Clear Payment History');
    clickButton('Cancel');

    expect(document.activeElement).toBe(findButton('Clear Payment History'));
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
      expect(document.activeElement).not.toBe(confirmButton());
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
