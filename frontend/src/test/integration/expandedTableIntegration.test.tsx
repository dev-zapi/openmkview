import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createSignal } from 'solid-js';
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
