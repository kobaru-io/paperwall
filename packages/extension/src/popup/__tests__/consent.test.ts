// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { renderConsent } from '../screens/consent.js';

it('continues only when the reader agrees', () => {
  document.body.innerHTML = '<main id="app"></main>';
  const onAgree = vi.fn();
  renderConsent(document.getElementById('app')!, onAgree);
  expect(onAgree).not.toHaveBeenCalled();

  document.querySelector('button')!.click();

  expect(onAgree).toHaveBeenCalledOnce();
});
