import { renderConsent } from './screens/consent.js';
import { renderSetup } from './screens/setup.js';
import { renderUnlock } from './screens/unlock.js';
import { renderPaymentPrompt, type PageState } from './screens/payment.js';
import { renderOnboarding } from './screens/onboarding.js';
import { focusNetworkSection } from './screens/settings-network.js';
import { renderTabBar, type TabName } from './components/tab-bar.js';
import { loadHistoryCache, clearHistoryCache } from './history-cache.js';
import { createTabContentRenderer } from './tab-content.js';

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
    const page = await readPageToPay();
    if (page) {
      showPaymentPrompt(app, address, page);
      return;
    }
  } catch {
    // Without the page state there is nothing to pay
  }
  await renderMainShell(app, address, initialTab);
}

/** The page of the active tab, when it can still be paid. */
async function readPageToPay(options: { readonly failedNetwork?: string } = {}): Promise<PageState | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const page = await chrome.runtime.sendMessage({ type: 'GET_PAGE_STATE', tabId: tab?.id ?? 0, ...options });
  if (!page.success || !page.detected || (page.payment && page.payment !== 'unknown')) return undefined;
  return { ...page, paymentUnknown: page.payment === 'unknown' } as PageState;
}

function showPaymentPrompt(app: HTMLElement, address: string, page: PageState): void {
  /** Shows the prompt for another network, unless the page is no longer the one approved. */
  async function showNextPrompt(): Promise<'drawn' | 'same' | 'changed'> {
    const next = await readPageToPay({ failedNetwork: page.network }).catch(() => undefined);
    if (!next || next.pageId !== page.pageId || next.url !== page.url || next.price !== page.price) return 'changed';
    if (next.network === page.network) return 'same';
    showPaymentPrompt(app, address, { ...next, approvedNetwork: page.network });
    return 'drawn';
  }

  renderPaymentPrompt(
    app,
    page,
    () => {
      clearHistoryCache();
      void renderMainShell(app, address, 'dashboard');
    },
    () => {
      void renderMainShell(app, address, 'budget');
    },
    async () => {
      await renderMainShell(app, address, 'settings');
      focusNetworkSection();
    },
    showNextPrompt,
  );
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
