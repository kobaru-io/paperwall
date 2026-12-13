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
 * moved to History or Stats while the clear was in flight, that tab is redrawn.
 */
export function createTabContentRenderer(
  content: HTMLElement,
  address: string,
  initialRecords: readonly PaymentRecord[],
  onNavigate: (tab: TabName) => void,
): (tab: TabName) => void {
  let records = initialRecords;
  let activeTab: TabName | undefined;

  function onHistoryCleared(): void {
    records = [];
    if (activeTab === 'history' || activeTab === 'stats') renderTab(activeTab);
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
        renderSettings(content, address, { onHistoryCleared });
        break;
    }
  }

  return renderTab;
}
