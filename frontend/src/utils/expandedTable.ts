import {
  ANNOTATION_HIGHLIGHT_ATTR,
  ANNOTATION_ID_ATTR,
  CHROME_SELECTOR,
} from './rangeHighlight';
import { SEARCH_MARK_ATTR } from './searchHighlight';

const TRANSIENT_MARK_SELECTOR = [
  `mark[${SEARCH_MARK_ATTR}]`,
  `mark[${ANNOTATION_HIGHLIGHT_ATTR}]`,
  `mark[${ANNOTATION_ID_ATTR}]`,
].join(',');

/**
 * Only known injected UI is removed. Author-supplied markup (including
 * buttons and other controls) is meaningful content and stays in the copy.
 */
const TRANSIENT_UI_SELECTOR = CHROME_SELECTOR;

const TRANSIENT_ATTRIBUTES = [
  SEARCH_MARK_ATTR,
  ANNOTATION_HIGHLIGHT_ATTR,
  ANNOTATION_ID_ATTR,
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

const READ_ONLY_CONTROL_SELECTOR = 'button, input, textarea, select, fieldset';

function unwrap(element: Element): void {
  const parent = element.parentNode;
  if (!parent) return;
  while (element.firstChild) {
    parent.insertBefore(element.firstChild, element);
  }
  element.remove();
}

/**
 * The dialog is a reading surface, so author form controls are neutralized:
 * their label and value text stays visible, but they cannot be edited,
 * submitted, or reached by keyboard focus.
 */
function makeControlsReadOnly(root: HTMLTableElement): void {
  for (const control of Array.from(root.querySelectorAll(READ_ONLY_CONTROL_SELECTOR))) {
    control.setAttribute('disabled', '');
    control.removeAttribute('tabindex');
  }

  for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
    element.removeAttribute('contenteditable');
  }
}

/**
 * Copies an already-sanitized rendered table for the Expanded Table dialog.
 * Search highlights, Annotation highlights, and injected UI chrome are
 * stripped while their text and inline formatting stay intact, so transient
 * state never looks like document content. Author content is preserved but
 * form controls become read-only.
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

  makeControlsReadOnly(clone);

  return clone;
}
