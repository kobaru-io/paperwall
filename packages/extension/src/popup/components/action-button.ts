// ── Public API ────────────────────────────────────────────────────

export function buildActionButton(
  label: string,
  variant: string,
  onClick: () => void,
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `btn ${variant} settings-action-btn`;
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}

/** Lays out the buttons that end a form or a confirmation side by side. */
export function buildButtonRow(...buttons: readonly HTMLButtonElement[]): HTMLElement {
  const row = document.createElement('div');
  row.className = 'button-row';
  row.append(...buttons);
  return row;
}
