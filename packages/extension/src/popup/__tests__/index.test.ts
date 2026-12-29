// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';

it('asks for consent before the wallet setup', async () => {
  document.body.innerHTML = '<main id="app"></main>';
  vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn().mockResolvedValue({ exists: false }) } });
  await import('../index.js');
  document.dispatchEvent(new Event('DOMContentLoaded'));

  await vi.waitFor(() => expect(document.querySelector('button')?.textContent).toBe('I agree'));
  expect(document.querySelector('input[type="password"]')).toBeNull();

  document.querySelector('button')!.click();
  expect(document.querySelector('input[type="password"]')).not.toBeNull();
});
