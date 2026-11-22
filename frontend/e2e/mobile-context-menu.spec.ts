import { test, expect, type Page } from '@playwright/test';

// Touch-and-hold opens the file tree context menu (iOS HIG gesture for
// context menus). Uses real CDP touch events so the browser synthesizes the
// same compatibility mouse sequence a phone produces — that sequence is what
// used to activate the row under the menu.

const longPress = async (page: Page, x: number, y: number, holdMs = 700) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  await page.waitForTimeout(holdMs);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
};

interface RowBox {
  path: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const listRows = (page: Page): Promise<RowBox[]> =>
  page.locator('.pierre-file-tree-host').first().evaluate((host) => {
    const root = host.shadowRoot!;
    return [...root.querySelectorAll<HTMLElement>('[data-type="item"]')].map((b) => {
      const r = b.getBoundingClientRect();
      return { path: b.dataset.itemPath ?? '', x: r.x, y: r.y, w: r.width, h: r.height };
    });
  });

const tapRow = async (page: Page, row: RowBox) => {
  await page.touchscreen.tap(row.x + row.w / 2, row.y + row.h / 2);
};

const menuItems = (page: Page) => page.locator('body > .ui-menu .ui-menu-item');

test.describe('mobile file tree context menu', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test.beforeEach(async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Open a project' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /openmkview/i }).first().click();
    await expect(page.locator('.pierre-file-tree-host').first()).toBeVisible();
    // Row coordinates must be measured after the drawer slide-in settles.
    await page.waitForTimeout(700);
    // The tree starts collapsed; expand the root so file rows exist.
    const rows = await listRows(page);
    const root = rows.find((r) => r.path === '/');
    if (root && !rows.some((r) => r.path === '/README.md')) {
      await tapRow(page, root);
      await expect.poll(async () => (await listRows(page)).length).toBeGreaterThan(1);
    }
  });

  test('touch and hold on a file row opens the menu without opening the file', async ({ page }) => {
    const file = (await listRows(page)).find((r) => r.path === '/README.md')!;
    await longPress(page, file.x + file.w / 2, file.y + file.h / 2);

    await expect(menuItems(page).first()).toBeVisible();
    await expect(menuItems(page).filter({ hasText: 'Export as PDF' })).toBeVisible();
    // The row must not have activated: drawer stays open, no file loaded.
    await expect(page.locator('.pierre-file-tree-host').first()).toBeVisible();
    await expect(page.getByTestId('mobile-topbar-title')).not.toHaveText(/readme/i);
  });

  test('menu items are 44px touch targets and stay tappable', async ({ page }) => {
    const file = (await listRows(page)).find((r) => r.path === '/README.md')!;
    await longPress(page, file.x + file.w / 2, file.y + file.h / 2);

    const copyItem = menuItems(page).filter({ hasText: 'Copy Path' });
    await expect(copyItem).toBeVisible();
    const box = await copyItem.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);

    await copyItem.tap();
    await expect(menuItems(page).first()).not.toBeVisible();
    // Tapping an item must not leak a click into the row underneath.
    await expect(page.locator('.pierre-file-tree-host').first()).toBeVisible();
    await expect(page.getByTestId('mobile-topbar-title')).not.toHaveText(/readme/i);
  });

  test('touch and hold on a folder opens the menu without expanding it', async ({ page }) => {
    const rowsBefore = await listRows(page);
    const folder = rowsBefore.find((r) => r.path === '/docs/')!;
    await longPress(page, folder.x + folder.w / 2, folder.y + folder.h / 2);

    await expect(menuItems(page).first()).toBeVisible();
    await expect(menuItems(page).filter({ hasText: 'Export as PDF' })).toHaveCount(0);
    // Long-press must not toggle the folder.
    expect((await listRows(page)).length).toBe(rowsBefore.length);
  });

  test('a quick tap still opens the file (no long-press interference)', async ({ page }) => {
    const file = (await listRows(page)).find((r) => r.path === '/README.md')!;
    await tapRow(page, file);
    await expect(page.getByTestId('mobile-topbar-title')).toHaveText(/readme/i);
  });
});
