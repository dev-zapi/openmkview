import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, fireEvent } from '@solidjs/testing-library';
import MarkdownView from '../../components/MarkdownView';
import type { Annotation } from '../../types';

global.fetch = vi.fn();

const TABLE = ['# Report', '', '| Name | Status |', '| --- | --- |', '| Alpha | Ready |', '| Beta | Done |', ''].join('\n');

const MULTI_TABLE = [
  '# Tables',
  '',
  '| First | Note |',
  '| --- | --- |',
  '| Alpha | plain |',
  '',
  '| Second | Detail |',
  '| --- | --- |',
  '| Beta | **bold** and [link](https://example.com) ![logo](/logo.png) |',
  '',
].join('\n');

const WIDE_TABLE = [
  '# Wide',
  '',
  '| Column one | Column two | Column three | Column four |',
  '| --- | --- | --- | --- |',
  '| This sentence is long enough that it must wrap once the table reaches its maximum width. | Another long sentence with enough words to wrap onto several lines. | A third long prose cell for good measure. | A fourth long prose cell so the table is genuinely wide. |',
  '',
].join('\n');

function expandedTableDialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="Expanded table"]'
  );
}

function jsonResponse(value: unknown): Response {
  return { ok: true, json: async () => value } as unknown as Response;
}

function storageSnapshot(): Array<[string, string | null]> {
  return Object.keys(localStorage)
    .sort()
    .map((key) => [key, localStorage.getItem(key)]);
}

function tableTextAnnotation(id: number, quote: string): Annotation {
  return {
    id,
    projectId: 1,
    relativePath: 'report.md',
    anchor: {
      version: 1,
      segments: [
        {
          kind: 'text',
          blockHash: 'blk-table',
          blockText: 'NameStatusAlphaReadyBetaDone',
          blockType: 'table',
          headingPath: ['Report'],
          quote,
          prefix: '',
          suffix: '',
        },
      ],
    },
    snapshot: null,
    resolved: false,
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
    notes: [],
  };
}

describe('Expanded Table in Markdown Preview', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    (global.fetch as any).mockReset();
    const { annotationStore } = await import('../../stores/annotationStore');
    annotationStore.reset();
  });

  afterEach(() => {
    document.documentElement.removeAttribute('data-table-wrap');
    document.documentElement.removeAttribute('data-table-density');
  });

  it('offers a focusable icon-only Expand table action outside the table', async () => {
    const { container } = render(() => <MarkdownView content={TABLE} theme="light" />);

    await waitFor(() => expect(container.querySelector('.table-wrapper')).toBeTruthy());

    const button = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand table"]'
    );
    expect(button).toBeTruthy();
    expect(button!.tagName).toBe('BUTTON');
    expect(button!.title).toBe('Expand table');
    expect(button!.closest('table')).toBeNull();
    expect(button!.closest('.table-wrapper')?.querySelector('table')).toBeTruthy();
    expect(button!.textContent?.trim()).toBe('');
  });

  it('opens the table belonging to the activated action with its formatting intact', async () => {
    const { container } = render(() => <MarkdownView content={MULTI_TABLE} theme="light" />);

    await waitFor(() =>
      expect(container.querySelectorAll('button[aria-label="Expand table"]')).toHaveLength(2)
    );

    const buttons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Expand table"]'
    );
    fireEvent.click(buttons[1]);

    await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
    const dialog = expandedTableDialog()!;

    expect(dialog.textContent).toContain('Beta');
    expect(dialog.textContent).not.toContain('Alpha');
    expect(dialog.querySelector('strong')?.textContent).toBe('bold');
    expect(dialog.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(dialog.querySelector('img')?.getAttribute('src')).toContain('logo.png');
    expect(dialog.querySelector('img')?.getAttribute('alt')).toBe('logo');
    // Text in the dialog stays selectable rather than being an image-only copy.
    expect(dialog.querySelector('table')).toBeTruthy();
  });

  it('omits search and annotation highlights but keeps their text', async () => {
    (global.fetch as any).mockResolvedValue(jsonResponse([tableTextAnnotation(7, 'Alpha')]));
    const { annotationStore } = await import('../../stores/annotationStore');
    await annotationStore.load(1, 'report.md');

    const { container } = render(() => (
      <MarkdownView
        content={TABLE}
        theme="light"
        searchQuery="Alpha"
        projectId={1}
        currentFilePath="report.md"
      />
    ));

    // Both transient layers exist in the body before expansion.
    await waitFor(() => {
      expect(container.querySelector('mark[data-search-highlight]')).toBeTruthy();
      expect(container.querySelector('mark[data-annotation-highlight]')).toBeTruthy();
    });

    fireEvent.click(container.querySelector('button[aria-label="Expand table"]')!);

    await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
    const dialog = expandedTableDialog()!;

    expect(dialog.textContent).toContain('Alpha');
    expect(dialog.querySelector('mark')).toBeNull();
    expect(dialog.querySelector('[data-search-highlight]')).toBeNull();
    expect(dialog.querySelector('[data-annotation-highlight]')).toBeNull();
    expect(dialog.querySelector('[data-annotation-id]')).toBeNull();
    expect(dialog.querySelector('.annotation-marker')).toBeNull();
    // Read-only: no editing or Annotation actions, only the shared close action.
    expect(dialog.querySelector('textarea, input')).toBeNull();
    const actionNames = Array.from(dialog.querySelectorAll('button')).map(
      (button) => button.getAttribute('aria-label') || button.textContent?.trim()
    );
    expect(actionNames).toEqual(['Close']);
  });

  it('dismisses through Escape, backdrop, and the close action, restoring focus', async () => {
    const { container } = render(() => <MarkdownView content={TABLE} theme="light" />);
    await waitFor(() =>
      expect(container.querySelector('button[aria-label="Expand table"]')).toBeTruthy()
    );
    const origin = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand table"]'
    )!;

    const open = () => fireEvent.click(origin);

    open();
    await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
    const dialog = expandedTableDialog()!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.className).toContain('animate-scale-in');

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(expandedTableDialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(origin));

    open();
    await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
    fireEvent.click(document.querySelector('[data-dialog-overlay]')!);
    await waitFor(() => expect(expandedTableDialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(origin));

    open();
    await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
    fireEvent.click(expandedTableDialog()!.querySelector('button[aria-label="Close"]')!);
    await waitFor(() => expect(expandedTableDialog()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(origin));
  });

  it('keeps keyboard focus inside the dialog', async () => {
    const { container } = render(() => <MarkdownView content={MULTI_TABLE} theme="light" />);
    await waitFor(() =>
      expect(container.querySelectorAll('button[aria-label="Expand table"]')).toHaveLength(2)
    );

    fireEvent.click(container.querySelectorAll('button[aria-label="Expand table"]')[1]);
    await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
    const dialog = expandedTableDialog()!;
    const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
    const link = dialog.querySelector<HTMLAnchorElement>('a[href]')!;

    await waitFor(() => expect(document.activeElement).toBe(close));

    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(link);
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('leaves the body table and table preferences untouched', async () => {
    document.documentElement.setAttribute('data-table-wrap', 'nowrap');
    document.documentElement.setAttribute('data-table-density', 'large');

    const { container } = render(() => <MarkdownView content={TABLE} theme="light" />);
    await waitFor(() => expect(container.querySelector('.table-wrapper')).toBeTruthy());

    const sourceTable = container.querySelector<HTMLTableElement>('.table-wrapper table')!;
    const tableBefore = sourceTable.outerHTML;
    const wrapperBefore = container.querySelector('.table-wrapper')!.outerHTML;
    const storageBefore = storageSnapshot();

    fireEvent.click(container.querySelector('button[aria-label="Expand table"]')!);
    await waitFor(() => expect(expandedTableDialog()).toBeTruthy());

    expect(container.querySelector('.table-wrapper table')!.outerHTML).toBe(tableBefore);
    expect(container.querySelector('.table-wrapper')!.outerHTML).toBe(wrapperBefore);
    expect(expandedTableDialog()!.querySelector('table')).not.toBe(sourceTable);
    expect(document.documentElement.getAttribute('data-table-wrap')).toBe('nowrap');
    expect(document.documentElement.getAttribute('data-table-density')).toBe('large');
    expect(storageSnapshot()).toEqual(storageBefore);
  });

  it('adds the action only to body tables, not the Frontmatter panel table', async () => {
    const withFrontmatter = [
      '---',
      'title: Report',
      'author: Ada',
      '---',
      '',
      '# Report',
      '',
      '| Name | Status |',
      '| --- | --- |',
      '| Alpha | Ready |',
      '',
    ].join('\n');

    const { container } = render(() => (
      <MarkdownView content={withFrontmatter} theme="light" />
    ));

    await waitFor(() => expect(container.querySelector('.table-wrapper')).toBeTruthy());
    expect(container.querySelector('.frontmatter-table')).toBeTruthy();
    expect(container.querySelector('.frontmatter-table .table-expand-btn')).toBeNull();
    expect(container.querySelectorAll('button[aria-label="Expand table"]')).toHaveLength(1);
  });

  it('builds the dialog from sanitized table content', async () => {
    const unsafe = [
      '# Unsafe',
      '',
      '| Image | Script |',
      '| --- | --- |',
      '| <img src="/x.png" onerror="alert(1)"> | <script>alert(2)</script> |',
      '',
    ].join('\n');

    const { container } = render(() => <MarkdownView content={unsafe} theme="light" />);
    await waitFor(() =>
      expect(container.querySelector('button[aria-label="Expand table"]')).toBeTruthy()
    );

    fireEvent.click(container.querySelector('button[aria-label="Expand table"]')!);
    await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
    const dialog = expandedTableDialog()!;

    expect(dialog.querySelector('script')).toBeNull();
    expect(dialog.querySelector('img')?.getAttribute('onerror')).toBeNull();
  });

  it('pins Expanded Table wrapping independently of both Table Wrapping preferences', async () => {
    const tableMarkup: string[] = [];

    for (const preference of ['wrap', 'nowrap'] as const) {
      document.documentElement.setAttribute('data-table-wrap', preference);

      const { container, unmount } = render(() => (
        <MarkdownView content={WIDE_TABLE} theme="light" />
      ));
      await waitFor(() =>
        expect(container.querySelector('button[aria-label="Expand table"]')).toBeTruthy()
      );

      fireEvent.click(container.querySelector('button[aria-label="Expand table"]')!);
      await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
      const dialog = expandedTableDialog()!;
      const surface = dialog.querySelector<HTMLElement>('.expanded-table-content')!;

      // The expanded surface normalizes the shared wrapping variable, so the
      // body's Table Wrapping preference cannot leak into the temporary copy.
      expect(surface.style.getPropertyValue('--md-table-white-space')).toBe('normal');
      tableMarkup.push(dialog.querySelector('table')!.outerHTML);

      unmount();
      await waitFor(() => expect(expandedTableDialog()).toBeNull());
    }

    // The same copy is produced under either preference.
    expect(tableMarkup[0]).toBe(tableMarkup[1]);
  });
});
