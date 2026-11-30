const TRANSIENT_MARK_SELECTOR = [
  'mark[data-search-highlight]',
  'mark[data-annotation-highlight]',
  'mark[data-annotation-id]',
].join(',');

const TRANSIENT_UI_SELECTOR = [
  '.annotation-marker',
  '.table-action-row',
  '.code-block-header',
  '.copy-button',
  '.diagram-toggle-btn',
  '.diagram-zoom-btn',
  'button',
].join(',');

const TRANSIENT_ATTRIBUTES = [
  'data-search-highlight',
  'data-annotation-highlight',
  'data-annotation-id',
  'data-annotation-ids',
  'data-block-id',
  'data-annotation-touch-hold',
];

const TRANSIENT_CLASSES = [
  'search-match',
  'search-match-current',
  'annotation-text-highlight',
  'annotation-highlighted',
  'annotation-resolved',
  'annotation-jump-target',
];

function unwrap(element: Element): void {
  const parent = element.parentNode;
  if (!parent) return;
  while (element.firstChild) {
    parent.insertBefore(element.firstChild, element);
  }
  element.remove();
}

/**
 * Copies an already-sanitized rendered table for the Expanded Table dialog.
 * Search highlights, Annotation highlights, and injected UI chrome are
 * stripped while their text and inline formatting stay intact, so transient
 * state never looks like document content.
 */
export function cloneExpandedTable(source: HTMLTableElement): HTMLTableElement {
  const clone = source.cloneNode(true) as HTMLTableElement;

  clone.querySelectorAll(TRANSIENT_MARK_SELECTOR).forEach(unwrap);
  clone.querySelectorAll(TRANSIENT_UI_SELECTOR).forEach((element) => element.remove());

  for (const element of [clone, ...Array.from(clone.querySelectorAll('*'))]) {
    for (const attribute of TRANSIENT_ATTRIBUTES) {
      element.removeAttribute(attribute);
    }
    element.classList.remove(...TRANSIENT_CLASSES);
  }

  return clone;
}
