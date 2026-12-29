// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { renderSettings } from '../screens/settings.js';
import {
  container,
  handlers,
  setupSettingsHistoryHarness,
  flush,
  deferred,
  sentOfType,
  blurWhenDisabled,
} from './helpers/settings-history-harness.js';

// ── Helpers ───────────────────────────────────────────────────────────

const SKALE = { order: ['skale'], fallback: true };
const BASE = { order: ['base'], fallback: true };

function find<T extends HTMLElement>(selector: string): T {
  const el = container.querySelector<T>(`.settings-network-section ${selector}`);
  if (!el) throw new Error(`"${selector}" not rendered`);
  return el;
}

function option(label: string): HTMLLabelElement {
  const el = Array.from(container.querySelectorAll<HTMLLabelElement>('.settings-network-option'))
    .find((l) => l.textContent === label);
  if (!el) throw new Error(`option "${label}" not rendered`);
  return el;
}

const radio = (label: string): HTMLInputElement => option(label).querySelector('input')!;
const group = (): HTMLFieldSetElement => find('fieldset');
const fallbackRow = (): HTMLElement => find('.settings-network-toggle');
const fallbackSwitch = (): HTMLButtonElement => find('[role="switch"]');
const errorText = (): string | null => find('[role="alert"]').textContent;

function selected(): string | undefined {
  return container.querySelector('.settings-network-option input:checked')?.parentElement?.textContent ?? undefined;
}

function sentPreferences(): unknown[] {
  return sentOfType('SET_NETWORK_PREFERENCE').map((message) => message['preference']);
}

async function open(preference: unknown = null): Promise<void> {
  handlers['GET_NETWORK_PREFERENCE'] = () => ({ success: true, preference });
  document.body.appendChild(container);
  renderSettings(container, '0xABC');
  await flush();
}

/** What an arrow key does in a browser: moves the focus and selects. */
function arrowTo(label: string): void {
  radio(label).focus();
  radio(label).click();
}

// ── Tests ─────────────────────────────────────────────────────────────

describe('renderSettings preferred network section', () => {
  setupSettingsHistoryHarness();

  it('is a radio group named by its heading', async () => {
    await open();

    const heading = container.querySelector(`#${group().getAttribute('aria-labelledby')}`);
    expect(heading?.textContent).toBe('Preferred network');
    expect(group().getAttribute('role')).toBe('radiogroup');
    const options = Array.from(group().querySelectorAll('label')).map((l) => l.textContent);
    expect(options).toEqual(['Automatic', 'SKALE', 'Base']);
  });

  describe('loading', () => {
    it('shows nothing as selected until the preference loads', async () => {
      const load = deferred<unknown>();
      handlers['GET_NETWORK_PREFERENCE'] = () => load.promise;
      renderSettings(container, '0xABC');
      await flush();

      expect(selected()).toBeUndefined();
      expect(group().disabled).toBe(true);
      expect(group().getAttribute('aria-busy')).toBe('true');
      expect(fallbackRow().hidden).toBe(true);

      load.resolve({ success: true, preference: BASE });
      await flush();

      expect(selected()).toBe('Base');
      expect(group().disabled).toBe(false);
      expect(group().hasAttribute('aria-busy')).toBe(false);
    });

    it.each([
      ['Automatic', null, true, null],
      ['SKALE', SKALE, false, 'true'],
      ['Base', { order: ['base'], fallback: false }, false, 'false'],
    ])('shows %s as stored', async (label, preference, switchHidden, checked) => {
      await open(preference);

      expect(selected()).toBe(label);
      expect(fallbackRow().hidden).toBe(switchHidden);
      if (!switchHidden) expect(fallbackSwitch().getAttribute('aria-checked')).toBe(checked);
      expect(errorText()).toBe('');
    });

    it.each([
      ['is refused', () => ({ success: false, error: 'Unauthorized sender' })],
      ['fails', () => { throw new Error('no service worker'); }],
      ['has no preference', () => ({ success: true })],
    ])('shows only an error when the answer %s', async (_name, handler) => {
      handlers['GET_NETWORK_PREFERENCE'] = handler;
      renderSettings(container, '0xABC');
      await flush();

      expect(group().hidden).toBe(true);
      expect(fallbackRow().hidden).toBe(true);
      expect(errorText()).toBe('Could not load your preferred network.');
    });
  });

  describe('choosing', () => {
    it.each([
      ['SKALE', null, SKALE],
      ['Base', null, BASE],
      ['Automatic', BASE, null],
    ])('saves %s at once', async (label, stored, sent) => {
      await open(stored);

      option(label).click();
      await flush();

      expect(sentPreferences()).toEqual([sent]);
      expect(selected()).toBe(label);
      expect(fallbackRow().hidden).toBe(sent === null);
    });

    it('keeps the switch as it is when the family changes', async () => {
      await open({ order: ['skale'], fallback: false });

      option('Base').click();
      await flush();

      expect(sentPreferences()).toEqual([{ order: ['base'], fallback: false }]);
      expect(fallbackSwitch().getAttribute('aria-checked')).toBe('false');
    });

    it('turns the fallback off and on, also from its label', async () => {
      await open(BASE);

      fallbackSwitch().click();
      await flush();
      expect(fallbackSwitch().getAttribute('aria-checked')).toBe('false');

      const label = fallbackRow().querySelector('label')!;
      expect(label.textContent).toBe("Use the other network when this one can't pay");
      label.click();
      await flush();

      expect(sentPreferences()).toEqual([{ order: ['base'], fallback: false }, BASE]);
      expect(fallbackSwitch().getAttribute('aria-checked')).toBe('true');
    });
  });

  describe('failing to save', () => {
    it('goes back to the saved network, with the focus, and shows the error', async () => {
      await open(SKALE);
      handlers['SET_NETWORK_PREFERENCE'] = () => ({ success: false, error: 'Storage is full' });

      arrowTo('Base');
      await flush();

      expect(selected()).toBe('SKALE');
      expect(document.activeElement).toBe(radio('SKALE'));
      expect(errorText()).toBe('Storage is full');
    });

    it('goes back to the saved switch, and clears the error on a retry that works', async () => {
      await open(BASE);
      const save = handlers['SET_NETWORK_PREFERENCE']!;
      handlers['SET_NETWORK_PREFERENCE'] = () => { throw new Error('no service worker'); };

      fallbackSwitch().click();
      await flush();
      expect(fallbackSwitch().getAttribute('aria-checked')).toBe('true');
      expect(fallbackSwitch().disabled).toBe(false);
      expect(errorText()).toBe('Could not save your preferred network.');

      handlers['SET_NETWORK_PREFERENCE'] = save;
      fallbackSwitch().click();
      await flush();
      expect(fallbackSwitch().getAttribute('aria-checked')).toBe('false');
      expect(errorText()).toBe('');
    });
  });

  describe('invalid stored value', () => {
    async function openInvalid(): Promise<void> {
      handlers['GET_NETWORK_PREFERENCE'] = () => ({ success: true, preference: null, invalid: true });
      document.body.appendChild(container);
      renderSettings(container, '0xABC');
      await flush();
    }

    it('selects nothing and asks to choose again', async () => {
      await openInvalid();

      expect(selected()).toBeUndefined();
      expect(group().disabled).toBe(false);
      expect(fallbackRow().hidden).toBe(true);
      expect(errorText()).toBe('Your saved choice could not be read. Choose again to allow payments.');
    });

    it.each([['Automatic', null], ['SKALE', SKALE], ['Base', BASE]])('is fixed by %s', async (label, sent) => {
      await openInvalid();

      option(label).click();
      await flush();

      expect(sentPreferences()).toEqual([sent]);
      expect(selected()).toBe(label);
      expect(errorText()).toBe('');
    });

    it('selects nothing again when the new choice is not saved', async () => {
      await openInvalid();
      handlers['SET_NETWORK_PREFERENCE'] = () => ({ success: false });

      option('Base').click();
      await flush();

      expect(selected()).toBeUndefined();
      expect(fallbackRow().hidden).toBe(true);
    });
  });

  describe('while saving', () => {
    it('disables the switch and gives the focus back to it', async () => {
      await open(BASE);
      const save = deferred<unknown>();
      handlers['SET_NETWORK_PREFERENCE'] = () => save.promise;
      blurWhenDisabled(fallbackSwitch());

      fallbackSwitch().focus();
      fallbackSwitch().click();
      expect(fallbackSwitch().disabled).toBe(true);

      save.resolve({ success: true });
      await flush();

      expect(fallbackSwitch().disabled).toBe(false);
      expect(document.activeElement).toBe(fallbackSwitch());
    });

    it('does not take the focus from where the reader went', async () => {
      await open(BASE);
      const save = deferred<unknown>();
      handlers['SET_NETWORK_PREFERENCE'] = () => save.promise;
      blurWhenDisabled(fallbackSwitch());
      fallbackSwitch().focus();
      fallbackSwitch().click();

      radio('Base').focus();
      save.resolve({ success: true });
      await flush();

      expect(document.activeElement).toBe(radio('Base'));
    });

    it('saves one choice at a time, and the last of quick changes wins', async () => {
      await open();
      const saves = [deferred<unknown>(), deferred<unknown>()];
      let calls = 0;
      handlers['SET_NETWORK_PREFERENCE'] = () => saves[calls++]!.promise;

      arrowTo('SKALE');
      arrowTo('Base');
      arrowTo('Automatic');
      arrowTo('Base');
      expect(sentPreferences()).toEqual([SKALE]);
      expect(selected()).toBe('Base');
      expect(document.activeElement).toBe(radio('Base'));

      saves[0]!.resolve({ success: true });
      await flush();
      expect(sentPreferences()).toEqual([SKALE, BASE]);

      saves[1]!.resolve({ success: true });
      await flush();
      expect(selected()).toBe('Base');
      expect(document.activeElement).toBe(radio('Base'));
      expect(fallbackSwitch().disabled).toBe(false);
    });

    it('goes back to the last choice that was saved when a later one fails', async () => {
      await open();
      const answers = [{ success: true }, { success: false, error: 'Storage is full' }];
      handlers['SET_NETWORK_PREFERENCE'] = () => answers.shift();

      arrowTo('SKALE');
      arrowTo('Base');
      await flush();

      expect(selected()).toBe('SKALE');
      expect(errorText()).toBe('Storage is full');
    });

    it('ignores the failure of a choice that was already replaced', async () => {
      await open();
      const answers = [{ success: false, error: 'Storage is full' }, { success: true }];
      handlers['SET_NETWORK_PREFERENCE'] = () => answers.shift();

      arrowTo('SKALE');
      arrowTo('Base');
      await flush();

      expect(selected()).toBe('Base');
      expect(errorText()).toBe('');
    });
  });
});
