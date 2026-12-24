// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PaymentRecord } from '../../background/history.js';

vi.mock('../screens/dashboard.js', () => ({ renderDashboard: vi.fn() }));
vi.mock('../screens/history-full.js', () => ({ renderHistoryFull: vi.fn() }));
vi.mock('../screens/stats.js', () => ({ renderStats: vi.fn() }));
vi.mock('../screens/budget.js', () => ({ renderBudget: vi.fn() }));
vi.mock('../screens/settings.js', () => ({ renderSettings: vi.fn() }));

import { createTabContentRenderer } from '../tab-content.js';
import { renderDashboard } from '../screens/dashboard.js';
import { renderHistoryFull } from '../screens/history-full.js';
import { renderStats } from '../screens/stats.js';
import { renderSettings } from '../screens/settings.js';
import { renderBudget } from '../screens/budget.js';

function makeRecord(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    requestId: 'req-1',
    origin: 'example.com',
    url: 'https://example.com/article',
    amount: '50000',
    formattedAmount: '0.05',
    network: 'eip155:324705682',
    asset: '0x2e08028E3C4c2356572E096d8EF835cD5C6030bD',
    from: '0xABC',
    to: '0xDEF',
    txHash: '0x123abc',
    status: 'confirmed',
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

describe('createTabContentRenderer', () => {
  let content: HTMLElement;
  const records = [makeRecord()];

  type ChangeListener = (changes: Record<string, { newValue?: unknown }>) => void;
  let storageListener: ChangeListener;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('chrome', {
      storage: { onChanged: { addListener: (listener: ChangeListener) => { storageListener = listener; } } },
    });
    content = document.createElement('div');
  });

  function clearHistoryFromSettings(): void {
    const options = vi.mocked(renderSettings).mock.calls.at(-1)?.[2];
    if (!options?.onHistoryCleared) throw new Error('settings rendered without onHistoryCleared');
    options.onHistoryCleared();
  }

  it('shows the new address on Home after the wallet was replaced in Settings', () => {
    const renderTab = createTabContentRenderer(content, '0xOLD', records, vi.fn());
    renderTab('settings');

    vi.mocked(renderSettings).mock.calls.at(-1)?.[2]?.onWalletChanged?.('0xNEW');
    renderTab('dashboard');
    renderTab('settings');

    expect(vi.mocked(renderDashboard).mock.calls.at(-1)?.[1]).toBe('0xNEW');
    expect(vi.mocked(renderSettings).mock.calls.at(-1)?.[1]).toBe('0xNEW');
  });

  it('redraws Home when another view replaced the wallet', () => {
    const renderTab = createTabContentRenderer(content, '0xOLD', records, vi.fn());
    renderTab('dashboard');

    storageListener({ paymentHistory: { newValue: [] } });
    expect(renderDashboard).toHaveBeenCalledTimes(1);

    storageListener({ wallet: { newValue: { address: '0xNEW' } } });
    expect(renderDashboard).toHaveBeenCalledTimes(2);
    expect(vi.mocked(renderDashboard).mock.calls.at(-1)?.[1]).toBe('0xNEW');
  });

  it('clears the content before rendering a tab', () => {
    content.textContent = 'previous tab';
    const renderTab = createTabContentRenderer(content, '0xABC', records, vi.fn());

    renderTab('budget');

    expect(content.textContent).toBe('');
  });

  it('passes the loaded records to the History and Stats tabs', () => {
    const renderTab = createTabContentRenderer(content, '0xABC', records, vi.fn());

    renderTab('history');
    renderTab('stats');

    expect(renderHistoryFull).toHaveBeenCalledWith(content, records);
    expect(renderStats).toHaveBeenCalledWith(content, records);
  });

  it('gives the History and Stats tabs no records after Settings clears the history', () => {
    const renderTab = createTabContentRenderer(content, '0xABC', records, vi.fn());

    renderTab('settings');
    expect(renderSettings).toHaveBeenCalledWith(content, '0xABC', expect.any(Object));
    clearHistoryFromSettings();
    renderTab('history');
    renderTab('stats');

    expect(renderHistoryFull).toHaveBeenLastCalledWith(content, []);
    expect(renderStats).toHaveBeenLastCalledWith(content, []);
  });

  describe('when the reader leaves Settings while the clear is in flight', () => {
    it.each(['history', 'stats'] as const)('redraws the open %s tab without records', (tab) => {
      const renderTab = createTabContentRenderer(content, '0xABC', records, vi.fn());
      const render = tab === 'history' ? renderHistoryFull : renderStats;

      renderTab('settings');
      renderTab(tab);
      expect(render).toHaveBeenLastCalledWith(content, records);
      clearHistoryFromSettings();

      expect(render).toHaveBeenCalledTimes(2);
      expect(render).toHaveBeenLastCalledWith(content, []);
    });

    it('redraws the open Home tab so it fetches the history again', () => {
      const renderTab = createTabContentRenderer(content, '0xABC', records, vi.fn());

      renderTab('settings');
      renderTab('dashboard');
      expect(renderDashboard).toHaveBeenCalledTimes(1);
      clearHistoryFromSettings();

      expect(renderDashboard).toHaveBeenCalledTimes(2);
      expect(renderDashboard).toHaveBeenLastCalledWith(content, '0xABC', expect.any(Function));
    });

    it.each(['settings', 'budget'] as const)('does not redraw the open %s tab', (tab) => {
      const renderTab = createTabContentRenderer(content, '0xABC', records, vi.fn());

      renderTab('settings');
      const onHistoryCleared = vi.mocked(renderSettings).mock.calls.at(-1)?.[2]?.onHistoryCleared;
      renderTab(tab);
      vi.clearAllMocks();
      onHistoryCleared?.();

      expect(onHistoryCleared).toBeDefined();
      expect(renderSettings).not.toHaveBeenCalled();
      expect(renderDashboard).not.toHaveBeenCalled();
      expect(renderHistoryFull).not.toHaveBeenCalled();
      expect(renderStats).not.toHaveBeenCalled();
      expect(renderBudget).not.toHaveBeenCalled();
    });
  });

  it('opens the History tab when the dashboard asks to view all payments', () => {
    const onNavigate = vi.fn();
    const renderTab = createTabContentRenderer(content, '0xABC', records, onNavigate);

    renderTab('dashboard');
    const onViewAll = vi.mocked(renderDashboard).mock.calls[0]?.[2];
    onViewAll?.();

    expect(renderDashboard).toHaveBeenCalledWith(content, '0xABC', expect.any(Function));
    expect(onNavigate).toHaveBeenCalledWith('history');
  });
});
