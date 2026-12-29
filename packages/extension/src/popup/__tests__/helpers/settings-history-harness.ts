import { vi, expect, beforeEach, afterEach } from 'vitest';
import { clearHistoryCache } from '../../history-cache.js';

// ── Types ─────────────────────────────────────────────────────────────

export type Handler = (message: Record<string, unknown>) => unknown;

// ── Shared State ──────────────────────────────────────────────────────
// Live ESM bindings: the beforeEach registered by
// setupSettingsHistoryHarness() reassigns them, and importers see the
// new values. Each test file runs in its own worker, so state never
// crosses files.

export let container: HTMLElement;
export let sent: Array<Record<string, unknown>>;
export let handlers: Record<string, Handler>;

// ── Setup ─────────────────────────────────────────────────────────────

/**
 * Registers the beforeEach/afterEach pair for the tests of the Settings
 * sections: a fresh container, a chrome stub that records every message and
 * answers it from `handlers`, and an empty popup history cache.
 */
export function setupSettingsHistoryHarness(): void {
  beforeEach(() => {
    container = document.createElement('div');
    sent = [];
    handlers = {
      GET_HISTORY_SETTINGS: () => ({ success: true, recordingEnabled: true }),
      SET_HISTORY_RECORDING: (message) => ({ success: true, recordingEnabled: message['enabled'] }),
      CLEAR_HISTORY: () => ({ success: true }),
      GET_NETWORK_PREFERENCE: () => ({ success: true, preference: null }),
      SET_NETWORK_PREFERENCE: (message) => ({ success: true, preference: message['preference'] }),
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
}

// ── DOM Helpers ───────────────────────────────────────────────────────

export function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function sentOfType(type: string): Array<Record<string, unknown>> {
  return sent.filter((message) => message['type'] === type);
}

export function historySwitch(): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>('.settings-history-switch');
  if (!el) throw new Error('history switch not rendered');
  return el;
}

export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

export function confirmButton(): HTMLButtonElement {
  const el = container.querySelector<HTMLButtonElement>('.settings-history-confirm-btn');
  if (!el) throw new Error('confirm button not rendered');
  return el;
}

export function toggleError(): string {
  return container.querySelector('.settings-history-error')?.textContent ?? '';
}

export function toggleStatus(): string {
  return container.querySelector('.settings-history-section > .settings-history-status')?.textContent ?? '';
}

export function switchRow(): HTMLElement {
  const el = container.querySelector<HTMLElement>('.settings-history-toggle');
  if (!el) throw new Error('history switch row not rendered');
  return el;
}

// A switch without aria-checked is invalid ARIA, so a failed load hides the whole row
export function expectSwitchHiddenWithLoadError(): void {
  expect(switchRow().hidden).toBe(true);
  expect(switchRow().contains(historySwitch())).toBe(true);
  expect(historySwitch().hasAttribute('aria-checked')).toBe(false);
  expect(historySwitch().hasAttribute('aria-busy')).toBe(false);
  expect(toggleError()).toBe('Could not load history settings.');
  expect(toggleStatus()).toBe('');
}

export function clearError(): string {
  return container.querySelector('.settings-history-section .warning-panel .field-error')?.textContent ?? '';
}

export function findButton(label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === label,
  );
  if (!button) throw new Error(`button "${label}" not rendered`);
  return button;
}

export function clickButton(label: string): void {
  findButton(label).click();
}

// Chrome drops focus from a focused button when it becomes disabled; jsdom does not
export function blurWhenDisabled(button: HTMLButtonElement): void {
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
