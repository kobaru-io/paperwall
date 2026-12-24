import { clearHistoryCache } from '../history-cache.js';
import { buildActionButton, buildButtonRow } from '../components/action-button.js';

// ── Public API ────────────────────────────────────────────────────

/**
 * Builds the Payment History section of the Settings tab.
 * `onHistoryCleared` runs after the service worker confirms the clear.
 */
export function buildHistorySection(onHistoryCleared?: () => void): HTMLElement {
  const section = document.createElement('section');
  section.className = 'settings-history-section';

  const heading = document.createElement('h3');
  heading.className = 'settings-section-heading';
  heading.textContent = 'Payment History';

  const intro = document.createElement('p');
  intro.className = 'settings-history-text';
  intro.textContent =
    'Paperwall saves a list of your payments, including the page URLs, on this device. ' +
    'The Home, History and Stats tabs are built from it.';

  const scope = document.createElement('details');
  scope.className = 'settings-history-scope';
  const scopeSummary = document.createElement('summary');
  scopeSummary.textContent = 'What these controls do not change';
  const scopeText = document.createElement('p');
  scopeText.className = 'settings-history-text';
  scopeText.textContent =
    'These controls only change that local list and the spending charts built from it. ' +
    'They do not change public blockchain records, records kept by the payment facilitator, ' +
    'your wallet, trusted sites, budget limits or spending counters, ' +
    'or the temporary data needed to finish a payment that is already in progress.';

  scope.append(scopeSummary, scopeText);

  const toggleWrap = document.createElement('div');
  toggleWrap.className = 'budget-toggle-wrap settings-history-toggle';

  const toggleLabel = document.createElement('span');
  toggleLabel.className = 'budget-toggle-label';
  toggleLabel.textContent = 'Record new payments';

  const toggleSwitch = document.createElement('button');
  toggleSwitch.type = 'button';
  toggleSwitch.className = 'budget-toggle-switch settings-history-switch';
  toggleSwitch.setAttribute('role', 'switch');
  toggleSwitch.setAttribute('aria-label', 'Record new payments in history');
  // No aria-checked until the service worker reports the real state
  toggleSwitch.setAttribute('aria-busy', 'true');
  toggleSwitch.disabled = true;

  toggleWrap.append(toggleLabel, toggleSwitch);

  const toggleStatus = document.createElement('p');
  toggleStatus.className = 'settings-history-status';
  toggleStatus.setAttribute('role', 'status');
  toggleStatus.setAttribute('aria-live', 'polite');

  const toggleError = document.createElement('p');
  toggleError.className = 'field-error settings-history-error';
  toggleError.setAttribute('role', 'alert');
  toggleError.setAttribute('aria-live', 'polite');

  let recordingEnabled = true;

  function applyRecordingState(enabled: boolean): void {
    recordingEnabled = enabled;
    toggleSwitch.setAttribute('aria-checked', String(enabled));
    toggleStatus.textContent = enabled
      ? 'New payments are saved to your history.'
      : 'Recording is off. New payments are not saved to your history.';
  }

  async function loadRecordingState(): Promise<void> {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'GET_HISTORY_SETTINGS' });
      if (response?.success === true && typeof response.recordingEnabled === 'boolean') {
        applyRecordingState(response.recordingEnabled);
        toggleSwitch.removeAttribute('aria-busy');
        toggleSwitch.disabled = false;
        return;
      }
    } catch {
      // Fall through to the error message below
    }
    // A switch with no known state has no valid aria-checked, so show only the error
    toggleSwitch.removeAttribute('aria-busy');
    toggleWrap.hidden = true;
    toggleError.textContent = 'Could not load history settings.';
  }

  toggleSwitch.addEventListener('click', async () => {
    const next = !recordingEnabled;
    const hadFocus = document.activeElement === toggleSwitch;
    toggleSwitch.disabled = true;
    toggleError.textContent = '';
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'SET_HISTORY_RECORDING',
        enabled: next,
      });
      if (response?.success === true) {
        applyRecordingState(next);
      } else {
        toggleError.textContent =
          typeof response?.error === 'string' ? response.error : 'Could not update history settings.';
      }
    } catch {
      toggleError.textContent = 'Could not update history settings.';
    } finally {
      toggleSwitch.disabled = false;
      // Disabling the focused switch drops keyboard focus, so put it back
      if (hadFocus) toggleSwitch.focus();
    }
  });

  const clearFlow = document.createElement('div');
  clearFlow.className = 'settings-flow-container';

  const clearBtn = buildActionButton('Clear Payment History', 'btn-danger-outline', () => {
    renderClearHistoryConfirm(clearFlow, clearBtn, onHistoryCleared);
  });

  section.append(heading, intro, toggleWrap, toggleStatus, toggleError, clearBtn, clearFlow, scope);

  void loadRecordingState();

  return section;
}

// ── Clear History Flow ────────────────────────────────────────────

function renderClearHistoryConfirm(
  flowContainer: HTMLElement,
  clearBtn: HTMLButtonElement,
  onHistoryCleared: (() => void) | undefined,
): void {
  flowContainer.innerHTML = '';

  const panel = document.createElement('div');
  panel.className = 'warning-panel';

  const icon = document.createElement('p');
  icon.className = 'warning-icon';
  icon.textContent = '⚠️';

  const title = document.createElement('h3');
  title.className = 'warning-title';
  title.textContent = 'Clear payment history?';

  const text = document.createElement('p');
  text.className = 'warning-text';
  text.textContent =
    'This permanently deletes every payment record saved on this device. ' +
    'The Home, History and Stats tabs will start empty. ' +
    'Your wallet, trusted sites, budget limits and spending counters stay as they are, ' +
    'and payments that are still settling will finish normally.';

  const errorEl = document.createElement('p');
  errorEl.className = 'field-error';
  errorEl.setAttribute('role', 'alert');
  errorEl.setAttribute('aria-live', 'polite');

  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = 'btn btn-danger settings-history-confirm-btn';
  confirmBtn.textContent = 'Clear History';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-secondary';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => {
    flowContainer.innerHTML = '';
    clearBtn.focus();
  });

  function setBusy(busy: boolean): void {
    confirmBtn.disabled = busy;
    cancelBtn.disabled = busy;
    clearBtn.disabled = busy;
    confirmBtn.textContent = busy ? 'Clearing…' : 'Clear History';
  }

  confirmBtn.addEventListener('click', async () => {
    const hadFocus = document.activeElement === confirmBtn;
    setBusy(true);
    errorEl.textContent = '';

    let error = 'Could not clear payment history.';
    try {
      const response = await chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' });
      if (response?.success === true) {
        clearHistoryCache();
        onHistoryCleared?.();
        clearBtn.disabled = false;
        renderClearHistoryDone(flowContainer);
        return;
      }
      if (typeof response?.error === 'string') error = response.error;
    } catch {
      // Keep the generic error message
    }

    errorEl.textContent = error;
    setBusy(false);
    // Disabling the focused button dropped keyboard focus, so put it back
    if (hadFocus) confirmBtn.focus();
  });

  panel.append(icon, title, text, errorEl, buildButtonRow(confirmBtn, cancelBtn));
  flowContainer.appendChild(panel);
  // The panel opens below the popup's visible area; focusing the safe choice scrolls to it
  cancelBtn.focus();
}

function renderClearHistoryDone(flowContainer: HTMLElement): void {
  flowContainer.innerHTML = '';

  const done = document.createElement('p');
  done.className = 'settings-history-status';
  done.setAttribute('role', 'status');
  done.tabIndex = -1;
  done.textContent = 'Payment history cleared.';

  flowContainer.appendChild(done);
  // The confirmation panel that held focus is gone, so focus the result
  done.focus();
}
