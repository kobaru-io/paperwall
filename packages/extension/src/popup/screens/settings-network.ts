import { NETWORK_FAMILIES, NETWORK_FAMILY_NAMES, type NetworkFamily } from '../../shared/constants.js';
import type { NetworkPreference } from '../../shared/network-preference.js';

// ── Types ─────────────────────────────────────────────────────────

/** `null` is the automatic choice. `undefined` means none is known: loading, or an invalid stored value. */
type Choice = NetworkPreference | null | undefined;

interface NetworkOptions {
  readonly group: HTMLFieldSetElement;
  readonly show: (choice: Choice) => void;
}

interface FallbackSwitch {
  readonly row: HTMLElement;
  readonly button: HTMLButtonElement;
  readonly show: (choice: Choice) => void;
}

// ── Public API ────────────────────────────────────────────────────

/** Builds the Preferred network section of the Settings tab. */
export function buildNetworkSection(): HTMLElement {
  const section = document.createElement('section');
  section.className = 'settings-network-section';

  const heading = document.createElement('h3');
  heading.className = 'settings-section-heading';
  heading.id = 'settings-network-heading';
  heading.textContent = 'Preferred network';

  const errorEl = document.createElement('p');
  errorEl.className = 'field-error';
  errorEl.setAttribute('role', 'alert');

  let shown: Choice;
  let saved: Choice;
  let saving = false;

  const options = buildOptions(heading.id, (family) => {
    void choose(family && { order: [family], fallback: shown?.fallback ?? true });
  });
  const fallback = buildFallbackSwitch(() => {
    if (shown) void choose({ ...shown, fallback: !shown.fallback });
  });

  function show(choice: Choice): void {
    shown = choice;
    options.show(choice);
    fallback.show(choice);
  }

  // One save at a time, so the last choice is also the last one stored. The
  // radios stay enabled meanwhile: disabling them would drop the focus and any
  // arrow key pressed before the save ends.
  async function choose(choice: NetworkPreference | null): Promise<void> {
    show(choice);
    errorEl.textContent = '';
    if (saving) return;

    saving = true;
    const hadFocus = document.activeElement === fallback.button;
    fallback.button.disabled = true;

    let sent: Choice;
    let error: string | undefined;
    do {
      sent = shown;
      error = await savePreference(sent ?? null);
      if (error === undefined) saved = sent;
    } while (shown !== sent);

    saving = false;
    fallback.button.disabled = false;
    // Disabling the focused switch dropped keyboard focus, so put it back
    if (hadFocus && document.activeElement === document.body) fallback.button.focus();

    if (error !== undefined) {
      show(saved);
      errorEl.textContent = error;
      // Arrow keys move from the focused radio, so it has to be the selected one
      if (options.group.contains(document.activeElement)) {
        options.group.querySelector<HTMLInputElement>('input:checked')?.focus();
      }
    }
  }

  async function load(): Promise<void> {
    const loaded = await loadPreference();
    options.group.removeAttribute('aria-busy');
    if (loaded === 'failed') {
      options.group.hidden = true;
      errorEl.textContent = 'Could not load your preferred network.';
      return;
    }
    options.group.disabled = false;
    if (loaded === 'invalid') {
      errorEl.textContent = 'Your saved choice could not be read. Choose again to allow payments.';
      return;
    }
    saved = loaded;
    show(loaded);
  }

  section.append(heading, options.group, fallback.row, errorEl);
  void load();
  return section;
}

/** Moves the reader to the section, when something else than the Settings tab opened it. */
export function focusNetworkSection(): void {
  const heading = document.getElementById('settings-network-heading');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  // Centered, because the tab bar covers the top of the popup
  heading.parentElement?.scrollIntoView({ block: 'center' });
}

// ── Controls ──────────────────────────────────────────────────────

function buildOptions(headingId: string, onChoose: (family: NetworkFamily | null) => void): NetworkOptions {
  const group = document.createElement('fieldset');
  group.className = 'settings-network-options';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-labelledby', headingId);
  group.setAttribute('aria-describedby', 'settings-network-help');
  // Nothing can be selected until the service worker reports the stored choice
  group.setAttribute('aria-busy', 'true');
  group.disabled = true;

  const help = document.createElement('p');
  help.className = 'settings-network-text';
  help.id = 'settings-network-help';
  help.textContent = 'Test networks are tried before real ones.';
  group.appendChild(help);

  const radios = new Map<NetworkFamily | null, HTMLInputElement>();
  for (const family of [null, ...NETWORK_FAMILIES]) {
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'network-preference';
    radio.addEventListener('change', () => onChoose(family));
    radios.set(family, radio);

    const label = document.createElement('label');
    label.className = 'settings-network-option';
    label.append(radio, family ? NETWORK_FAMILY_NAMES[family] : 'Automatic');
    group.appendChild(label);
  }

  return {
    group,
    show: (choice) => {
      const selected = choice ? choice.order[0] : choice;
      for (const [family, radio] of radios) radio.checked = family === selected;
    },
  };
}

function buildFallbackSwitch(onToggle: () => void): FallbackSwitch {
  const row = document.createElement('div');
  row.className = 'budget-toggle-wrap settings-network-toggle';
  row.hidden = true;

  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'settings-network-fallback';
  button.className = 'budget-toggle-switch';
  button.setAttribute('role', 'switch');
  button.addEventListener('click', onToggle);

  const label = document.createElement('label');
  label.className = 'budget-toggle-label';
  label.htmlFor = button.id;
  label.textContent = "Use the other network when this one can't pay";

  row.append(label, button);

  return {
    row,
    button,
    show: (choice) => {
      row.hidden = !choice;
      if (choice) button.setAttribute('aria-checked', String(choice.fallback));
    },
  };
}

// ── Messages ──────────────────────────────────────────────────────

async function loadPreference(): Promise<NetworkPreference | null | 'invalid' | 'failed'> {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GET_NETWORK_PREFERENCE' });
    if (response?.success !== true || response.preference === undefined) return 'failed';
    return response.invalid === true ? 'invalid' : (response.preference as NetworkPreference | null);
  } catch {
    return 'failed';
  }
}

/** Resolves with what went wrong, or with nothing when the choice was saved. */
async function savePreference(preference: NetworkPreference | null): Promise<string | undefined> {
  const failure = 'Could not save your preferred network.';
  try {
    const response = await chrome.runtime.sendMessage({ type: 'SET_NETWORK_PREFERENCE', preference });
    if (response?.success === true) return undefined;
    return typeof response?.error === 'string' ? response.error : failure;
  } catch {
    return failure;
  }
}
