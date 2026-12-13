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
