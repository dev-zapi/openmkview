import { test, expect } from './fixtures';

test.describe('Expanded Table smoke flow', () => {
  test.beforeEach(async ({ page }) => {
    // Mock dev server: project 1 serves /src/pages/index.md with a GFM table.
    await page.goto('/project/1/files/%2Fsrc%2Fpages%2Findex.md');
    await page.waitForLoadState('domcontentloaded');
  });

  test('opens and closes an Expanded Table from a body table', async ({ page }) => {
    await expect(page.locator('.markdown-wrapper')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.markdown-view .table-wrapper table')).toBeVisible({
      timeout: 15000,
    });

    const expand = page.getByRole('button', { name: 'Expand table' }).first();
    await expect(expand).toBeVisible();
    await expand.click();

    const dialog = page.getByRole('dialog', { name: 'Expanded table' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('table')).toBeVisible();
    await expect(dialog).toContainText('Markdown Preview');
    // The original body table stays in place while the dialog is open.
    await expect(page.locator('.markdown-view .table-wrapper table')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(expand).toBeFocused();

    await expand.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(expand).toBeFocused();
  });
});
