import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';

const FIXTURE_PATH = '/project/1/files/%2Fsrc%2Fpages%2Ftables.md';

async function openFixture(page: Page) {
  await page.goto(FIXTURE_PATH);
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('.markdown-wrapper')).toBeVisible({ timeout: 15000 });
  // The mobile shell can restore with its navigation drawer open; dismiss it
  // so the table surface is reachable. Escape is a no-op on the desktop shell.
  const drawer = page.getByRole('dialog', { name: 'Navigation drawer' });
  if (await drawer.isVisible().catch(() => false)) {
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
  }
  await expect(page.locator('.markdown-view .table-wrapper table').first()).toBeVisible({
    timeout: 15000,
  });
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, 'expected element to be laid out').not.toBeNull();
  return box!;
}

function expandedContent(dialog: Locator) {
  return dialog.locator('.expanded-table-content');
}

async function openExpanded(page: Page, marker: string) {
  const wrapper = page
    .locator('.markdown-view .table-wrapper')
    .filter({ hasText: marker })
    .first();
  await expect(wrapper).toBeVisible({ timeout: 15000 });
  await wrapper.getByRole('button', { name: 'Expand table' }).click();

  const dialog = page.getByRole('dialog', { name: 'Expanded table' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('table')).toBeVisible();
  // Geometry assertions must measure the settled surface, not a frame of the
  // shared open motion.
  await dialog.evaluate(async (element) => {
    const animations = element.getAnimations({ subtree: true });
    await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
  });
  return dialog;
}

function scrollMetrics(locator: Locator) {
  return locator.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
}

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

test.describe('Expanded Table fits content to the viewport', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openFixture(page);
  });

  test('narrow table keeps its intrinsic shrink-to-fit width inside desktop gutters', async ({
    page,
  }) => {
    const dialog = await openExpanded(page, 'Narrow A');
    const viewport = page.viewportSize()!;
    const dialogBox = await boxOf(dialog);
    const contentBox = await boxOf(expandedContent(dialog));
    const tableBox = await boxOf(dialog.getByRole('table'));

    // Intrinsic width: the copied table shrinks to its content instead of
    // being stretched across the dialog or the viewport.
    expect(tableBox.width).toBeLessThan(contentBox.width - 8);
    expect(tableBox.width).toBeLessThan(viewport.width / 2);
    expect(tableBox.width).toBeLessThanOrEqual(400);

    // Desktop gutters: 24px on every side of the dialog.
    expect(dialogBox.x).toBeGreaterThanOrEqual(23);
    expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(viewport.width - 23);
    expect(dialogBox.y).toBeGreaterThanOrEqual(23);
    expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(viewport.height - 23);

    const metrics = await scrollMetrics(expandedContent(dialog));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 2);
  });

  test('wide prose table takes the capped desktop width and wraps instead of scrolling', async ({
    page,
  }) => {
    const dialog = await openExpanded(page, 'Wide one');
    const viewport = page.viewportSize()!;
    const dialogBox = await boxOf(dialog);

    // The table max-content is far wider than the viewport, so the dialog is
    // capped at viewport minus 24px gutters on each side.
    expect(Math.abs(dialogBox.width - (viewport.width - 48))).toBeLessThanOrEqual(2);
    expect(dialogBox.x).toBeGreaterThanOrEqual(23);
    expect(dialogBox.x).toBeLessThanOrEqual(25);

    const contentBox = await boxOf(expandedContent(dialog));
    const metrics = await scrollMetrics(expandedContent(dialog));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 2);

    const tableBox = await boxOf(dialog.getByRole('table'));
    expect(tableBox.width).toBeGreaterThan(contentBox.width - 48);

    // Normal wrapping at the cap: a long prose cell becomes multiple lines.
    const cellBox = await boxOf(dialog.getByRole('cell', { name: /This long sentence/ }));
    expect(cellBox.height).toBeGreaterThan(40);
  });

  test('unbreakable tokens scroll horizontally without moving the dialog header', async ({
    page,
  }) => {
    const dialog = await openExpanded(page, 'Token kind');
    const content = expandedContent(dialog);
    const metrics = await scrollMetrics(content);

    // Long URLs and inline code stay intact and remain reachable through the
    // table content area's horizontal scroll.
    expect(metrics.scrollWidth).toBeGreaterThan(metrics.clientWidth + 20);

    const heading = dialog.getByRole('heading', { name: 'Expanded table' });
    const close = dialog.getByRole('button', { name: 'Close' });
    const headingBefore = await boxOf(heading);
    await content.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    const headingAfter = await boxOf(heading);

    // The dialog header and close action stay put and reachable.
    expect(Math.abs(headingAfter.x - headingBefore.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(headingAfter.y - headingBefore.y)).toBeLessThanOrEqual(1);
    await expect(close).toBeVisible();
    const closeBox = await boxOf(close);
    expect(closeBox.x).toBeGreaterThanOrEqual(0);
    expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  });

  test('tall table scrolls vertically with a sticky header and visible chrome', async ({
    page,
  }) => {
    const dialog = await openExpanded(page, 'Tall one');
    const viewport = page.viewportSize()!;
    const dialogBox = await boxOf(dialog);

    // Height is capped by the usable viewport with 24px gutters.
    expect(Math.abs(dialogBox.height - (viewport.height - 48))).toBeLessThanOrEqual(2);
    expect(dialogBox.y).toBeGreaterThanOrEqual(23);
    expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(viewport.height - 23);

    const content = expandedContent(dialog);
    const contentBox = await boxOf(content);
    const metrics = await scrollMetrics(content);
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight + 100);

    const table = dialog.getByRole('table');
    const headerCell = table.locator('thead th').first();
    const firstRow = table.locator('tbody tr').first();
    const rowBefore = await boxOf(firstRow);

    await content.evaluate((element) => {
      element.scrollTop = 400;
    });

    await expect
      .poll(async () => {
        const box = await headerCell.boundingBox();
        return box ? Math.round(box.y) : 9999;
      })
      .toBeLessThanOrEqual(Math.round(contentBox.y + 2));

    // The column header sticks to the top of the scrolling content area while
    // body rows move up.
    const headerAfter = await boxOf(headerCell);
    expect(Math.abs(headerAfter.y - contentBox.y)).toBeLessThanOrEqual(3);
    const rowAfter = await boxOf(firstRow);
    expect(rowAfter.y).toBeLessThan(rowBefore.y - 100);

    // Dialog chrome stays visible, outside the scrolling region.
    await expect(dialog.getByRole('heading', { name: 'Expanded table' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeVisible();
  });

  test('body Expand table action stays put while the body table scrolls horizontally', async ({
    page,
  }) => {
    await page.evaluate(() =>
      document.documentElement.setAttribute('data-table-wrap', 'nowrap'),
    );
    const wrapper = page
      .locator('.markdown-view .table-wrapper')
      .filter({ hasText: 'Token kind' })
      .first();
    const scroll = wrapper.locator('.table-scroll');
    await expect(scroll).toHaveCount(1);

    const metrics = await scrollMetrics(scroll);
    expect(metrics.scrollWidth).toBeGreaterThan(metrics.clientWidth + 20);

    const expand = wrapper.getByRole('button', { name: 'Expand table' });
    const before = await boxOf(expand);
    await scroll.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    const after = await boxOf(expand);
    expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(1);
  });
});

test.describe('Expanded Table Table Wrapping independence', () => {
  for (const preference of ['wrap', 'nowrap'] as const) {
    test(`body keeps ${preference} wrapping while the Expanded Table wraps`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await openFixture(page);
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-table-wrap', value),
        preference,
      );

      const bodyWrapper = page
        .locator('.markdown-view .table-wrapper')
        .filter({ hasText: 'Wide one' })
        .first();
      const bodyCell = bodyWrapper.getByRole('cell', { name: /This long sentence/ });
      await expect(bodyCell).toBeVisible();
      expect(await bodyCell.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe(
        preference === 'nowrap' ? 'nowrap' : 'normal',
      );

      await bodyWrapper.getByRole('button', { name: 'Expand table' }).click();
      const dialog = page.getByRole('dialog', { name: 'Expanded table' });
      await expect(dialog).toBeVisible();

      // The temporary copy always wraps normally at the viewport cap.
      const expandedCell = dialog.getByRole('cell', { name: /This long sentence/ });
      expect(await expandedCell.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe(
        'normal',
      );
      const metrics = await scrollMetrics(expandedContent(dialog));
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 2);

      // Opening the dialog leaves the body table's own preference intact.
      expect(await bodyCell.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe(
        preference === 'nowrap' ? 'nowrap' : 'normal',
      );
      expect(
        await page.evaluate(() => document.documentElement.getAttribute('data-table-wrap')),
      ).toBe(preference);
    });
  }
});

test.describe('Expanded Table on a narrow mobile viewport', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('keeps smaller horizontal gutters instead of a full-screen surface', async ({ page }) => {
    await openFixture(page);
    const dialog = await openExpanded(page, 'Wide one');
    const viewport = page.viewportSize()!;
    const dialogBox = await boxOf(dialog);

    expect(dialogBox.x).toBeGreaterThanOrEqual(11);
    expect(dialogBox.x).toBeLessThanOrEqual(13);
    expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(viewport.width - 11);
    expect(dialogBox.width).toBeLessThan(viewport.width - 12);
    expect(dialogBox.width).toBeGreaterThan(300);

    const metrics = await scrollMetrics(expandedContent(dialog));
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 2);
  });

  test('caps the dialog height and scrolls a tall table vertically', async ({ page }) => {
    await openFixture(page);
    const dialog = await openExpanded(page, 'Tall one');
    const viewport = page.viewportSize()!;
    const dialogBox = await boxOf(dialog);

    expect(Math.abs(dialogBox.height - (viewport.height - 24))).toBeLessThanOrEqual(2);
    expect(dialogBox.y).toBeGreaterThanOrEqual(11);
    expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(viewport.height - 11);

    const metrics = await scrollMetrics(expandedContent(dialog));
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight + 100);
  });
});
