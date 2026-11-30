import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createSignal } from 'solid-js';
import { render, waitFor, fireEvent } from '@solidjs/testing-library';
import MarkdownView from '../../components/MarkdownView';
import { assignBlockAnchors } from '../../utils/annotationBlocks';
import { normalizeBlockText } from '../../utils/blockModel';
import { applyCustomStylesheet } from '../../utils/settings';
import type { Annotation } from '../../types';

global.fetch = vi.fn();

const TABLE = ['# Report', '', '| Name | Status |', '| --- | --- |', '| Alpha | Ready |', '| Beta | Done |', ''].join('\n');

const RAW_BARE_TABLE = [
  '<table>',
  '<thead><tr><th>Name</th><th>Status</th></tr></thead>',
  '<tbody><tr><td>Alpha</td><td>Ready</td></tr></tbody>',
  '</table>',
].join('\n');

const RAW_ATTR_TABLE = [
  '<table class="data" border="1">',
  '<thead><tr><th>Name</th><th>Status</th></tr></thead>',
  '<tbody><tr><td>Alpha</td><td>Ready</td></tr></tbody>',
  '</table>',
].join('\n');

/** Annotation identity as it existed before wrapper/action normalization. */
function rawTableModel(heading: string, rawTable: string) {
  const root = document.createElement('div');
  root.innerHTML = `<h1>${heading}</h1>`;
  const probe = document.createElement('div');
  probe.innerHTML = rawTable;
  root.appendChild(probe.firstElementChild!);
  const block = assignBlockAnchors(root).find(
    (candidate) => candidate.model.type === 'table'
  );
  return block!.model;
}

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

  it('offers the same action and dialog for bare and attributed raw HTML tables', async () => {
    const attributedBeta = [
      '<table class="data" id="raw-beta" border="1">',
      '<thead><tr><th>Name</th><th>Status</th></tr></thead>',
      '<tbody><tr><td>Beta</td><td>Done</td></tr></tbody>',
      '</table>',
    ].join('\n');
    const content = ['# Raw Tables', '', RAW_BARE_TABLE, '', attributedBeta, ''].join('\n');

    const { container } = render(() => <MarkdownView content={content} theme="light" />);

    await waitFor(() =>
      expect(container.querySelectorAll('button[aria-label="Expand table"]')).toHaveLength(2)
    );
    expect(container.querySelectorAll('.table-wrapper')).toHaveLength(2);
    for (const table of container.querySelectorAll('.table-wrapper table')) {
      expect(table.closest('.table-action-row')).toBeNull();
    }

    const buttons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Expand table"]'
    );

    fireEvent.click(buttons[0]);
    await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
    expect(expandedTableDialog()!.textContent).toContain('Alpha');
    expect(expandedTableDialog()!.textContent).not.toContain('Beta');
    fireEvent.keyDown(expandedTableDialog()!, { key: 'Escape' });
    await waitFor(() => expect(expandedTableDialog()).toBeNull());

    fireEvent.click(buttons[1]);
    await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
    const dialog = expandedTableDialog()!;
    expect(dialog.textContent).toContain('Beta');
    expect(dialog.textContent).not.toContain('Alpha');
    expect(dialog.querySelector('table')?.className).toContain('data');
    expect(dialog.querySelector('table')?.id).toBe('raw-beta');
  });

  it('keeps raw HTML table Annotation identity stable across normalization', async () => {
    const content = ['# Raw', '', RAW_ATTR_TABLE, ''].join('\n');
    const { container } = render(() => <MarkdownView content={content} theme="light" />);
    await waitFor(() => expect(container.querySelector('.table-wrapper table')).toBeTruthy());

    const wrapper = container.querySelector<HTMLElement>('.table-wrapper')!;
    const table = wrapper.querySelector('table')!;

    // The wrapper is the Annotation block and already carries the action.
    expect(wrapper.classList.contains('annotation-block')).toBe(true);
    expect(
      wrapper.querySelector('.table-action-row button[aria-label="Expand table"]')
    ).toBeTruthy();

    const before = rawTableModel('Raw', RAW_ATTR_TABLE);

    expect(wrapper.getAttribute('data-block-id')).toBe(before.id);
    expect(before.type).toBe('table');
    expect(before.text).toBe(normalizeBlockText(table.textContent || ''));
    expect(before.headingPath).toEqual(['Raw']);
  });

  it('does not mark an existing raw HTML table Annotation Outdated', async () => {
    const content = ['# Raw', '', RAW_ATTR_TABLE, ''].join('\n');
    const before = rawTableModel('Raw', RAW_ATTR_TABLE);
    const annotation: Annotation = {
      id: 41,
      projectId: 1,
      relativePath: 'raw.md',
      anchor: {
        version: 1,
        segments: [
          {
            kind: 'block',
            blockHash: before.id,
            blockText: before.text,
            blockType: 'table',
            headingPath: before.headingPath,
          },
        ],
      },
      snapshot: null,
      resolved: false,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
      notes: [],
    };
    (global.fetch as any).mockResolvedValue(jsonResponse([annotation]));
    const { annotationStore } = await import('../../stores/annotationStore');
    await annotationStore.load(1, 'raw.md');

    const { container } = render(() => (
      <MarkdownView
        content={content}
        theme="light"
        projectId={1}
        currentFilePath="raw.md"
      />
    ));

    await waitFor(() => {
      expect(
        container.querySelector('.table-wrapper')?.getAttribute('data-annotation-id')
      ).toBe('41');
    });
    expect(annotationStore.outdatedSnapshots().has(41)).toBe(false);
    expect(
      container
        .querySelector('.table-wrapper .annotation-marker')
        ?.classList.contains('has-annotation')
    ).toBe(true);
  });

  it('keeps sanitized raw table attributes while excluding action chrome from content', async () => {
    const raw = [
      '# Raw',
      '',
      '<table class="data" id="raw-table" border="1" onclick="alert(1)">',
      '<thead><tr><th>Name</th><th>Status</th></tr></thead>',
      '<tbody><tr><td>Alpha</td><td><script>alert(2)</script>Ready</td></tr></tbody>',
      '</table>',
      '',
    ].join('\n');

    const { container } = render(() => <MarkdownView content={raw} theme="light" />);
    await waitFor(() => expect(container.querySelector('.table-wrapper table')).toBeTruthy());

    const table = container.querySelector<HTMLTableElement>('.table-wrapper table')!;
    expect(table.classList.contains('data')).toBe(true);
    expect(table.id).toBe('raw-table');
    expect(table.getAttribute('border')).toBe('1');
    expect(table.getAttribute('onclick')).toBeNull();
    expect(table.querySelector('script')).toBeNull();
    expect(table.textContent).toContain('Ready');

    // Annotation block text comes from the table only, never the action row.
    const markerLabel = container
      .querySelector('.table-wrapper .annotation-marker')
      ?.getAttribute('aria-label');
    expect(markerLabel).toContain('NameStatus');
    expect(markerLabel).not.toContain('Expand table');

    fireEvent.click(container.querySelector('button[aria-label="Expand table"]')!);
    await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
    const dialog = expandedTableDialog()!;
    expect(dialog.querySelector('table')?.id).toBe('raw-table');
    expect(dialog.querySelector('table')?.getAttribute('class')).toContain('data');
    expect(dialog.querySelector('script')).toBeNull();
    expect(dialog.textContent).toContain('Ready');
  });

  it('leaves the Frontmatter panel table without the action beside a raw body table', async () => {
    const withFrontmatter = [
      '---',
      'title: Raw',
      '---',
      '',
      '# Raw',
      '',
      RAW_BARE_TABLE,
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

async function openFirstExpandedTable(container: HTMLElement): Promise<HTMLElement> {
  await waitFor(() =>
    expect(container.querySelector('button[aria-label="Expand table"]')).toBeTruthy()
  );
  fireEvent.click(container.querySelector('button[aria-label="Expand table"]')!);
  await waitFor(() => expect(expandedTableDialog()).toBeTruthy());
  return expandedTableDialog()!;
}

function linkTable(): string {
  return [
    '# Report',
    '',
    '## Details',
    '',
    '| Kind | Target |',
    '| --- | --- |',
    '| File | [Next](./next.md) |',
    '| Anchor | [Jump](#details) |',
    '| Web | [Site](https://example.com) |',
    '| Mail | [Mail](mailto:team@example.com) |',
    '| Phone | [Call](tel:+15550100) |',
    '',
  ].join('\n');
}

describe('Expanded Table navigation and stale content', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    (global.fetch as any).mockReset();
    const { annotationStore } = await import('../../stores/annotationStore');
    annotationStore.reset();
  });

  it('closes and opens the resolved target when following a relative file link', async () => {
    const onFileOpen = vi.fn();
    const { container } = render(() => (
      <MarkdownView
        content={linkTable()}
        theme="light"
        currentFilePath="docs/report.md"
        projectId={1}
        onFileOpen={onFileOpen}
      />
    ));

    const dialog = await openFirstExpandedTable(container);
    const link = dialog.querySelector<HTMLAnchorElement>('a[data-relative-path]')!;
    expect(link).toBeTruthy();
    expect(link.textContent).toBe('Next');
    expect(link.getAttribute('href')).toBe('#');

    fireEvent.click(link);

    expect(onFileOpen).toHaveBeenCalledWith('docs/next.md');
    await waitFor(() => expect(expandedTableDialog()).toBeNull());
  });

  it('closes and moves the Markdown body to an in-document anchor', async () => {
    const { container } = render(() => <MarkdownView content={linkTable()} theme="light" />);

    const dialog = await openFirstExpandedTable(container);
    const link = dialog.querySelector<HTMLAnchorElement>('a[href="#details"]')!;
    expect(link).toBeTruthy();
    expect(link.textContent).toBe('Jump');

    fireEvent.click(link);

    await waitFor(() => expect(expandedTableDialog()).toBeNull());
    const heading = container.querySelector<HTMLElement>('#details')!;
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('keeps the dialog open and preserves safe new-tab behavior for external links', async () => {
    const { container } = render(() => <MarkdownView content={linkTable()} theme="light" />);

    const dialog = await openFirstExpandedTable(container);
    const external = Array.from(dialog.querySelectorAll<HTMLAnchorElement>('a[href]')).filter(
      (link) => /^(https:|mailto:|tel:)/.test(link.getAttribute('href') ?? '')
    );

    expect(external.map((link) => link.textContent)).toEqual(['Site', 'Mail', 'Call']);
    for (const link of external) {
      expect(link.getAttribute('href')).toMatch(/^(https:|mailto:|tel:)/);
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    }

    for (const link of external) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(expandedTableDialog()).toBeTruthy();
    }
  });

  it('closes when the current file changes', async () => {
    const [path, setPath] = createSignal('docs/one.md');
    const { container } = render(() => (
      <MarkdownView content={TABLE} theme="light" currentFilePath={path()} projectId={1} />
    ));

    await openFirstExpandedTable(container);
    setPath('docs/two.md');

    await waitFor(() => expect(expandedTableDialog()).toBeNull());
  });

  it('closes stale content instead of refreshing it when the document changes', async () => {
    const [content, setContent] = createSignal(TABLE);
    const { container } = render(() => (
      <MarkdownView content={content()} theme="light" />
    ));

    await openFirstExpandedTable(container);
    const origin = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand table"]'
    )!;
    const originFocus = vi.spyOn(origin, 'focus');

    setContent('# Replaced\n\nNo tables remain.');

    await waitFor(() => expect(expandedTableDialog()).toBeNull());
    await waitFor(() =>
      expect(container.querySelector('button[aria-label="Expand table"]')).toBeNull()
    );
    expect(origin.isConnected).toBe(false);
    expect(originFocus).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(origin);
  });

  it('stays open across visual-only theme changes and closes without touching a detached origin', async () => {
    const codeAndTable = [
      '# Report',
      '',
      '```js',
      'const answer = 42;',
      '```',
      '',
      '| Name | Status |',
      '| --- | --- |',
      '| Alpha | Ready |',
      '',
    ].join('\n');
    const [theme, setTheme] = createSignal<'light' | 'dark'>('light');
    const { container } = render(() => (
      <MarkdownView content={codeAndTable} theme={theme()} />
    ));

    await openFirstExpandedTable(container);
    const origin = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand table"]'
    )!;
    const originFocus = vi.spyOn(origin, 'focus');

    setTheme('dark');

    // A theme rerender replaces the body table and its action, but the open
    // dialog keeps its detached copy.
    await waitFor(() =>
      expect(container.querySelector('button[aria-label="Expand table"]')).not.toBe(origin)
    );
    expect(origin.isConnected).toBe(false);
    expect(expandedTableDialog()).toBeTruthy();
    expect(expandedTableDialog()!.textContent).toContain('Alpha');

    fireEvent.keyDown(expandedTableDialog()!, { key: 'Escape' });

    await waitFor(() => expect(expandedTableDialog()).toBeNull());
    expect(originFocus).not.toHaveBeenCalled();
  });
});

describe('Expanded Table visual settings', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    (global.fetch as any).mockReset();
    const { annotationStore } = await import('../../stores/annotationStore');
    annotationStore.reset();
  });

  afterEach(() => {
    document.documentElement.removeAttribute('data-table-density');
    document.documentElement.removeAttribute('data-table-wrap');
    document.documentElement.style.removeProperty('--markdown-size');
    document.getElementById('omkv-custom-stylesheet')?.remove();
  });

  it('renders the copied table inside the current Markdown theme context', async () => {
    const { container } = render(() => <MarkdownView content={TABLE} theme="light" />);
    const dialog = await openFirstExpandedTable(container);

    const markdown = dialog.querySelector<HTMLElement>('.markdown-view');
    expect(markdown).toBeTruthy();
    expect(markdown!.getAttribute('data-theme')).toBe('light');
    expect(markdown!.querySelector('table')).toBeTruthy();

    // The Custom Stylesheet is scoped to .markdown-view; the dialog chrome
    // itself must stay outside that scope so the stylesheet cannot reach the
    // application shell.
    expect(dialog.classList.contains('markdown-view')).toBe(false);
    expect(dialog.querySelector('.expanded-table-header')?.closest('.markdown-view')).toBeNull();
    expect(dialog.querySelector('h2')?.closest('.markdown-view')).toBeNull();
  });

  it('updates theme, typography, density, and Custom Stylesheet while open without recreating the copy', async () => {
    const [theme, setTheme] = createSignal<'light' | 'dark'>('light');
    const { container } = render(() => <MarkdownView content={TABLE} theme={theme()} />);
    const dialog = await openFirstExpandedTable(container);
    const tableBefore = dialog.querySelector('table')!;
    const markdownBefore = dialog.querySelector<HTMLElement>('.markdown-view')!;

    // Visual-only changes: none of these may close the dialog or swap content.
    document.documentElement.setAttribute('data-table-density', 'large');
    document.documentElement.setAttribute('data-table-wrap', 'nowrap');
    document.documentElement.style.setProperty('--markdown-size', '19px');
    applyCustomStylesheet('td { color: rgb(7, 123, 231); }');
    setTheme('dark');

    await waitFor(() =>
      expect(dialog.querySelector<HTMLElement>('.markdown-view')?.getAttribute('data-theme')).toBe(
        'dark'
      )
    );
    expect(expandedTableDialog()).toBe(dialog);
    expect(dialog.querySelector('table')).toBe(tableBefore);
    expect(dialog.querySelector('.markdown-view')).toBe(markdownBefore);
    expect(dialog.textContent).toContain('Alpha');

    // The Custom Stylesheet stays wrapped in the established scoped form, and
    // the dialog's table now lives inside the only element it can reach.
    const style = document.getElementById('omkv-custom-stylesheet');
    expect(style?.textContent).toContain('@scope (.markdown-view)');
    expect(style?.textContent).toContain('rgb(7, 123, 231)');
    expect(markdownBefore.contains(tableBefore)).toBe(true);

    // The original body table and persisted preferences stay untouched.
    expect(container.querySelector('.table-wrapper table')).toBeTruthy();
    expect(document.documentElement.getAttribute('data-table-density')).toBe('large');
    expect(document.documentElement.getAttribute('data-table-wrap')).toBe('nowrap');
  });

  it('preserves column alignment attributes from the body table', async () => {
    const aligned = [
      '# Aligned',
      '',
      '| Left | Center | Right |',
      '| :--- | :---: | ---: |',
      '| l | c | r |',
      '',
    ].join('\n');
    const { container } = render(() => <MarkdownView content={aligned} theme="light" />);
    const dialog = await openFirstExpandedTable(container);

    const bodyAlignments = Array.from(
      container.querySelectorAll('.table-wrapper tbody td')
    ).map((cell) => cell.getAttribute('align'));
    const dialogAlignments = Array.from(dialog.querySelectorAll('tbody td')).map((cell) =>
      cell.getAttribute('align')
    );

    expect(bodyAlignments).toEqual(['left', 'center', 'right']);
    expect(dialogAlignments).toEqual(bodyAlignments);
  });
});
