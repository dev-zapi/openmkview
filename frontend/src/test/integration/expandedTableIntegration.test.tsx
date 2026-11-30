import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor, fireEvent } from '@solidjs/testing-library';
import MarkdownView from '../../components/MarkdownView';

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

describe('Expanded Table in Markdown Preview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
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
});
