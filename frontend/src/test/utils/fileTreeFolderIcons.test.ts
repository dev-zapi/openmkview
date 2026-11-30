import { describe, expect, it } from 'vitest';
import {
  FILE_TREE_FOLDER_ICON_CSS,
  FOLDER_CLOSED_MASK,
  FOLDER_OPEN_MASK,
} from '../../utils/fileTreeFolderIcons';

function decodeMask(mask: string): SVGElement {
  const match = /^url\("data:image\/svg\+xml,(.*)"\)$/.exec(mask);
  expect(match, `mask is an SVG data URI: ${mask}`).not.toBeNull();
  const svg = new DOMParser().parseFromString(
    decodeURIComponent(match![1]),
    'image/svg+xml',
  );
  expect(svg.querySelector('parsererror')).toBeNull();
  return svg.documentElement as unknown as SVGElement;
}

describe('fileTreeFolderIcons', () => {
  it('encodes open and closed folder glyphs as SVG masks', () => {
    for (const mask of [FOLDER_OPEN_MASK, FOLDER_CLOSED_MASK]) {
      const svg = decodeMask(mask);
      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(svg.querySelector('path')?.getAttribute('d')).toBeTruthy();
    }
    expect(FOLDER_OPEN_MASK).not.toBe(FOLDER_CLOSED_MASK);
  });

  it('colors the glyph from the icon lane so themes keep working', () => {
    expect(FILE_TREE_FOLDER_ICON_CSS).toContain('background-color: currentColor');
  });

  it('defaults to the open glyph and collapses only on aria-expanded=false', () => {
    // Sticky rows are expanded ancestors without aria-expanded, so the open
    // glyph must not depend on that attribute being present.
    const folderRule = FILE_TREE_FOLDER_ICON_CSS.slice(
      FILE_TREE_FOLDER_ICON_CSS.indexOf("[data-item-type='folder'] >"),
    );
    expect(folderRule).toContain(FOLDER_OPEN_MASK);
    expect(FILE_TREE_FOLDER_ICON_CSS).toContain(
      "[data-item-type='folder'][aria-expanded='false'] > [data-item-section='icon']::after",
    );
    expect(FILE_TREE_FOLDER_ICON_CSS).toContain(FOLDER_CLOSED_MASK);
  });

  it('reserves the chevron slot on file rows to keep labels aligned', () => {
    expect(FILE_TREE_FOLDER_ICON_CSS).toContain(
      "[data-item-type='file'] > [data-item-section='icon'] > svg",
    );
    expect(FILE_TREE_FOLDER_ICON_CSS).toContain(
      'margin-inline-start: calc(var(--trees-icon-width) + 4px)',
    );
  });
});
