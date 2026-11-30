import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@solidjs/testing-library';
import MarkdownView from '../../components/MarkdownView';

const TABLE = ['# Report', '', '| Name | Status |', '| --- | --- |', '| Alpha | Ready |', '| Beta | Done |', ''].join('\n');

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
});
