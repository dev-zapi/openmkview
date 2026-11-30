/**
 * Folder glyphs for the file tree.
 *
 * `@pierre/trees` renders only a chevron in a directory row's icon lane
 * (`FileTreeView` picks `file-tree-icon-chevron` for directories and
 * `file-tree-icon-file` otherwise), and its icon config has no directory rule
 * — `byFileName` / `byFileExtension` only apply to the file slot. The folder
 * glyph is therefore injected as a pseudo-element through `unsafeCSS`.
 *
 * The icon lane grows from one icon width to chevron + glyph, and file rows
 * reserve the chevron slot so sibling file and directory labels stay aligned.
 */

// Material-style folder outlines, filled black: only the alpha channel matters
// for `mask-image`, and `background-color: currentColor` supplies the muted
// color the design language asks for.
const FOLDER_OPEN_PATH =
  'M20 6h-8l-2-2H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm0 12H4V8h16v10z';
const FOLDER_CLOSED_PATH =
  'M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z';

function folderMask(path: string): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path d='${path}'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export const FOLDER_OPEN_MASK = folderMask(FOLDER_OPEN_PATH);
export const FOLDER_CLOSED_MASK = folderMask(FOLDER_CLOSED_PATH);

export const FILE_TREE_FOLDER_ICON_CSS = `
  /* Two icon slots per row: chevron + glyph. */
  [data-item-type] > [data-item-section='icon'] {
    width: calc(var(--trees-icon-width) * 2 + 4px);
    justify-content: flex-start;
    gap: 4px;
  }

  /* Files have no chevron; keep their glyph in the second slot. */
  [data-item-type='file'] > [data-item-section='icon'] > svg {
    margin-inline-start: calc(var(--trees-icon-width) + 4px);
  }

  [data-item-type='folder'] > [data-item-section='icon']::after {
    content: '';
    flex-shrink: 0;
    width: var(--trees-icon-width);
    height: var(--trees-icon-width);
    background-color: currentColor;
    -webkit-mask-size: contain;
    mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-image: ${FOLDER_OPEN_MASK};
    mask-image: ${FOLDER_OPEN_MASK};
  }

  /* Sticky rows carry no aria-expanded but are always expanded ancestors,
     so the open glyph is the default and collapsed rows opt out. */
  [data-item-type='folder'][aria-expanded='false'] > [data-item-section='icon']::after {
    -webkit-mask-image: ${FOLDER_CLOSED_MASK};
    mask-image: ${FOLDER_CLOSED_MASK};
  }
`;
