import { renderConsent } from './screens/consent.js';
import { renderSetup } from './screens/setup.js';
import { renderUnlock } from './screens/unlock.js';
import { renderPaymentPrompt } from './screens/payment.js';
import { renderOnboarding } from './screens/onboarding.js';
import { focusNetworkSection } from './screens/settings-network.js';
import { renderTabBar, type TabName } from './components/tab-bar.js';
import { loadHistoryCache, clearHistoryCache } from './history-cache.js';
import { createTabContentRenderer } from './tab-content.js';
import type { NetworkPreference, NetworkProblem } from '../shared/network-preference.js';

// ── Popup Router ────────────────────────────────────────────────────
// Routes to the correct screen based on wallet state and page context.

async function init(): Promise<void> {
  const app = document.getElementById('app');
  if (!app) return;

  // Handle #tab= hash when opened as a full browser tab
  const hashMatch = window.location.hash.match(/^#tab=(\w+)$/);
  const hashTab = (hashMatch?.[1] as TabName | undefined) ?? 'dashboard';

  try {
    const state = await chrome.runtime.sendMessage({
      type: 'GET_WALLET_STATE',
    });

    if (!state.exists) {
      renderConsent(app, () => {
        renderSetup(app, (address: string) => {
          clearHistoryCache();
          // Check if onboarding needed before showing dashboard
          void checkOnboardingThenRender(app, address);
        });
      });
    } else if (!state.unlocked) {
      renderUnlock(app, async () => {
        const updated = await chrome.runtime.sendMessage({
          type: 'GET_WALLET_STATE',
        });
        clearHistoryCache();
        await showMainOrPayment(app, updated.address as string, hashTab);
      });
    } else {
      await showMainOrPayment(app, state.address as string, hashTab);
    }
  } catch (err) {
    app.innerHTML = '';
    const errorMsg = document.createElement('p');
    errorMsg.className = 'field-error';
    errorMsg.setAttribute('role', 'alert');
    errorMsg.textContent =
      err instanceof Error ? err.message : 'Failed to load wallet state.';
    app.appendChild(errorMsg);
  }
}

async function checkOnboardingThenRender(
  app: HTMLElement,
  address: string,
): Promise<void> {
  try {
    const rulesResponse = await chrome.runtime.sendMessage({ type: 'GET_AUTO_PAY_RULES' });
    if (rulesResponse?.success) {
      const rules = rulesResponse.rules as { onboardingCompleted?: boolean } | undefined;
      if (rules && !rules.onboardingCompleted) {
        renderOnboarding(app, () => {
          renderMainShell(app, address, 'dashboard');
        });
        return;
      }
    }
  } catch {
    // If rules fetch fails, skip onboarding
  }
  renderMainShell(app, address, 'dashboard');
}

async function showMainOrPayment(
  app: HTMLElement,
  address: string,
  initialTab: TabName,
): Promise<void> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabId = tab?.id ?? 0;
    const pageState = await chrome.runtime.sendMessage({ type: 'GET_PAGE_STATE', tabId });

    if (pageState.success && pageState.detected && (!pageState.payment || pageState.payment === 'unknown')) {
      renderPaymentPrompt(
        app,
        {
          origin: pageState.origin as string,
          price: pageState.price as string,
          network: pageState.network as string,
          facilitatorUrl: pageState.facilitatorUrl as string,
          autoPayReason: pageState.autoPayReason as string | undefined,
          paymentUnknown: pageState.payment === 'unknown',
          pageId: pageState.pageId as string,
          url: pageState.url as string,
          networkPreference: pageState.networkPreference as NetworkPreference | null | undefined,
          networkProblem: pageState.networkProblem as NetworkProblem | undefined,
          refusedNetworks: pageState.refusedNetworks as readonly string[] | undefined,
          canAfford: pageState.canAfford as boolean | undefined,
        },
        () => {
          clearHistoryCache();
          renderMainShell(app, address, 'dashboard');
        },
        () => {
          renderMainShell(app, address, 'budget');
        },
        async () => {
          await renderMainShell(app, address, 'settings');
          focusNetworkSection();
        },
        () => showMainOrPayment(app, address, initialTab),
      );
    } else {
      await renderMainShell(app, address, initialTab);
    }
  } catch {
    await renderMainShell(app, address, initialTab);
  }
}

async function renderMainShell(
  app: HTMLElement,
  address: string,
  initialTab: TabName,
): Promise<void> {
  // Restore last active tab from session storage, prefer hash param
  const stored = await chrome.storage.session.get('activeTab');
  const activeTab: TabName =
    initialTab !== 'dashboard'
      ? initialTab
      : ((stored['activeTab'] as TabName | undefined) ?? 'dashboard');

  // Pre-load history cache for History + Stats tabs
  const records = await loadHistoryCache();

  app.innerHTML = '';
  // Setup, unlock and payment screens add their own padding to the app root
  app.style.padding = '';

  // Tab bar container (fixed at top)
  const tabBarContainer = document.createElement('div');
  tabBarContainer.className = 'tab-bar-container';

  // Content area
  const content = document.createElement('div');
  content.className = 'tab-content';
  content.id = 'tab-content';

  app.appendChild(tabBarContainer);
  app.appendChild(content);

  const renderTabContent = createTabContentRenderer(content, address, records, switchTab);

  function switchTab(tab: TabName): void {
    void chrome.storage.session.set({ activeTab: tab });
    renderTabBar(tabBarContainer, tab, switchTab);
    renderTabContent(tab);
  }

  switchTab(activeTab);
}

document.addEventListener('DOMContentLoaded', () => {
  void init();
});
