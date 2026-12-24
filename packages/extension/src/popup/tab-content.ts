import type { PaymentRecord } from '../background/history.js';
import type { TabName } from './components/tab-bar.js';
import { renderDashboard } from './screens/dashboard.js';
import { renderHistoryFull } from './screens/history-full.js';
import { renderStats } from './screens/stats.js';
import { renderSettings } from './screens/settings.js';
import { renderBudget } from './screens/budget.js';

// ── Public API ────────────────────────────────────────────────────

/**
 * Returns a function that renders one tab into `content`.
 * It keeps the records shared by the History and Stats tabs and drops them
 * once Settings reports that the payment history was cleared. If the reader
 * moved to History, Stats or Home while the clear was in flight, that tab is
 * redrawn. Home loads the history itself, and a load that started before the
 * clear finished may still show the deleted records; redrawing loads it again.
 */
export function createTabContentRenderer(
  content: HTMLElement,
  initialAddress: string,
  initialRecords: readonly PaymentRecord[],
  onNavigate: (tab: TabName) => void,
): (tab: TabName) => void {
  let address = initialAddress;
  let records = initialRecords;
  let activeTab: TabName | undefined;

  function onHistoryCleared(): void {
    records = [];
    if (activeTab === 'history' || activeTab === 'stats' || activeTab === 'dashboard') {
      renderTab(activeTab);
    }
  }

  function onWalletChanged(newAddress: string): void {
    address = newAddress;
  }

  function renderTab(tab: TabName): void {
    activeTab = tab;
    content.innerHTML = '';
    switch (tab) {
      case 'dashboard':
        renderDashboard(content, address, () => onNavigate('history'));
        break;
      case 'history':
        renderHistoryFull(content, records);
        break;
      case 'budget':
        renderBudget(content);
        break;
      case 'stats':
        renderStats(content, records);
        break;
      case 'settings':
        renderSettings(content, address, { onHistoryCleared, onWalletChanged });
        break;
    }
  }

  // Another view of the extension, such as the full tab, can replace the wallet
  chrome.storage.onChanged.addListener((changes) => {
    const wallet = changes['wallet']?.newValue as { address?: string } | undefined;
    if (!wallet?.address || wallet.address === address) return;
    address = wallet.address;
    if (activeTab === 'dashboard') renderTab(activeTab);
  });

  return renderTab;
}
