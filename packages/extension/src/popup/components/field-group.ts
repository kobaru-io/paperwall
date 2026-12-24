// ── Public API ────────────────────────────────────────────────────

/** Keeps a label next to its input, apart from the gap between screen blocks. */
export function buildFieldGroup(label: HTMLLabelElement, input: HTMLInputElement): HTMLElement {
  const group = document.createElement('div');
  group.className = 'field-group';
  group.append(label, input);
  return group;
}
