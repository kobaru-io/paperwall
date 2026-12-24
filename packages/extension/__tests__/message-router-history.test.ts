import { describe, it, expect, beforeEach, vi } from 'vitest';
import { handleMessage, _resetBruteForceStateForTest } from '../src/background/message-router.js';
import { createStorageMock } from './helpers/storage-mock.js';

// ── Chrome API Mocks ────────────────────────────────────────────────

const localStorageMock = createStorageMock();
const sessionStorageMock = createStorageMock();

vi.stubGlobal('chrome', {
  storage: {
    local: localStorageMock,
    session: sessionStorageMock,
  },
  runtime: {
    id: 'test-extension-id',
    getURL: vi.fn((path: string) => `chrome-extension://test-extension-id/${path}`),
    onMessage: { addListener: vi.fn() },
    lastError: null,
  },
  action: {
    setBadgeText: vi.fn(),
    setBadgeBackgroundColor: vi.fn(),
  },
  tabs: {
    onRemoved: { addListener: vi.fn() },
  },
});

beforeEach(async () => {
  localStorageMock._reset();
  sessionStorageMock._reset();
  vi.clearAllMocks();
  // Restore getURL implementation after clearAllMocks wipes it
  vi.mocked(chrome.runtime.getURL).mockImplementation((path: string) =>
    `chrome-extension://test-extension-id/${path}`
  );
  // Reset brute-force state to prevent leakage between describe blocks
  await _resetBruteForceStateForTest();
});

// ── Helper ──────────────────────────────────────────────────────────

function sendMessage(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    handleMessage(
      message as chrome.runtime.MessageEvent,
      { url: 'chrome-extension://test-extension-id/popup.html' } as chrome.runtime.MessageSender,
      (response: unknown) => resolve(response as Record<string, unknown>),
    );
  });
}

// ── Tests ───────────────────────────────────────────────────────────

describe('message-router', () => {
  describe('GET_HISTORY_SETTINGS / SET_HISTORY_RECORDING', () => {
    it('reports recording as enabled by default', async () => {
      const response = await sendMessage({ type: 'GET_HISTORY_SETTINGS' });
      expect(response).toEqual({ success: true, recordingEnabled: true });
    });

    it('turns recording off and reports the new value', async () => {
      const setResponse = await sendMessage({ type: 'SET_HISTORY_RECORDING', enabled: false });
      expect(setResponse).toEqual({ success: true, recordingEnabled: false });

      const getResponse = await sendMessage({ type: 'GET_HISTORY_SETTINGS' });
      expect(getResponse).toEqual({ success: true, recordingEnabled: false });
      expect(localStorageMock._getStore()['historyRecordingEnabled']).toBe(false);
    });

    it('rejects a non-boolean enabled value and keeps the setting', async () => {
      const response = await sendMessage({ type: 'SET_HISTORY_RECORDING', enabled: 'false' });
      expect(response.success).toBe(false);
      expect(response.error).toBe('Invalid parameters: enabled (boolean) required');
      expect('historyRecordingEnabled' in localStorageMock._getStore()).toBe(false);
    });
  });

  describe('CLEAR_HISTORY', () => {
    it('removes payment history and keeps wallet, trusted sites and budget counters', async () => {
      await sendMessage({ type: 'CREATE_WALLET', password: 'pw' });
      await sendMessage({
        type: 'AUTO_PAY_INIT_DEFAULTS',
        dailyLimitRaw: '2000000',
        monthlyLimitRaw: '20000000',
        defaultSiteBudgetRaw: '500000',
      });
      await sendMessage({
        type: 'AUTO_PAY_TRUST_SITE',
        origin: 'https://example.com',
        maxAmountRaw: '100000',
      });
      const rulesBefore = localStorageMock._getStore()['autoPayRules'] as Record<string, unknown>;
      await localStorageMock.set({
        autoPayRules: { ...rulesBefore, dailySpentRaw: '150000', monthlySpentRaw: '900000' },
        paymentHistory: [{ requestId: 'r-1', origin: 'https://example.com', url: 'https://example.com/a' }],
      });
      const walletBefore = structuredClone(localStorageMock._getStore()['wallet']);
      const rulesWithSpend = structuredClone(localStorageMock._getStore()['autoPayRules']);

      const response = await sendMessage({ type: 'CLEAR_HISTORY' });

      expect(response).toEqual({ success: true });
      const after = localStorageMock._getStore();
      expect('paymentHistory' in after).toBe(false);
      expect(after['wallet']).toEqual(walletBefore);
      expect(after['autoPayRules']).toEqual(rulesWithSpend);
      expect(localStorageMock.clear).not.toHaveBeenCalled();

      const history = await sendMessage({ type: 'GET_HISTORY', limit: 10, offset: 0 });
      expect(history).toEqual({ success: true, records: [] });
    });

    it('reports the storage error and keeps payment history when removal fails', async () => {
      await localStorageMock.set({
        paymentHistory: [{ requestId: 'r-1', origin: 'https://example.com', url: 'https://example.com/a' }],
      });
      localStorageMock.remove.mockRejectedValueOnce(new Error('storage unavailable'));

      const response = await sendMessage({ type: 'CLEAR_HISTORY' });

      expect(response).toEqual({ success: false, error: 'storage unavailable' });
      expect('paymentHistory' in localStorageMock._getStore()).toBe(true);
    });
  });

  describe('sender URL authorization', () => {
    function sendWithSender(
      message: Record<string, unknown>,
      sender: Partial<chrome.runtime.MessageSender>,
    ): Promise<Record<string, unknown>> {
      return new Promise((resolve) => {
        handleMessage(
          message as chrome.runtime.MessageEvent,
          sender as chrome.runtime.MessageSender,
          (response: unknown) => resolve(response as Record<string, unknown>),
        );
      });
    }

    it.each([
      { type: 'GET_HISTORY_SETTINGS' },
      { type: 'SET_HISTORY_RECORDING', enabled: false },
      { type: 'CLEAR_HISTORY' },
    ])('rejects $type from a web page', async (message) => {
      await localStorageMock.set({ paymentHistory: [{ requestId: 'keep-me' }] });

      const response = await sendWithSender(message, { url: 'https://evil.example.com/page' });

      expect(response).toEqual({ success: false, error: 'Unauthorized sender' });
      expect(localStorageMock._getStore()['paymentHistory']).toEqual([{ requestId: 'keep-me' }]);
      expect('historyRecordingEnabled' in localStorageMock._getStore()).toBe(false);
    });
  });
});
