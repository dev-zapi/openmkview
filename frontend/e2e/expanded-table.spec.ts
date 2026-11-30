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

  test('raw HTML table without thead keeps its first-row headers sticky', async ({ page }) => {
    const dialog = await openExpanded(page, 'Raw one');
    const content = expandedContent(dialog);
    const contentBox = await boxOf(content);
    const metrics = await scrollMetrics(content);
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight + 100);

    const table = dialog.getByRole('table');
    const headerCell = table.locator('th').first();
    // Semantic author header cells with no thead must still stick.
    expect(await headerCell.evaluate((element) => getComputedStyle(element).position)).toBe(
      'sticky',
    );

    const bodyRow = table.locator('tr').nth(1);
    const bodyBefore = await boxOf(bodyRow);

    await content.evaluate((element) => {
      element.scrollTop = 400;
    });

    await expect
      .poll(async () => {
        const box = await headerCell.boundingBox();
        return box ? Math.round(box.y) : 9999;
      })
      .toBeLessThanOrEqual(Math.round(contentBox.y + 2));

    const headerAfter = await boxOf(headerCell);
    expect(Math.abs(headerAfter.y - contentBox.y)).toBeLessThanOrEqual(3);
    // The body row scrolls up while the header stays pinned to the top.
    const bodyAfter = await boxOf(bodyRow);
    expect(bodyAfter.y).toBeLessThan(bodyBefore.y - 100);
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

/** Toggle the theme control programmatically until the app paints dark. */
async function ensureDarkTheme(page: Page) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const dark = await page
      .locator('html')
      .evaluate((element) => element.classList.contains('dark-theme'));
    if (dark) return;
    await page.evaluate(() =>
      document.querySelector<HTMLButtonElement>('button[title^="Theme:"]')?.click(),
    );
    await page.waitForTimeout(120);
  }
  throw new Error('could not switch the app to the dark theme');
}

/** Mirror applyCustomStylesheet: one scoped style element, appended last. */
async function injectCustomStylesheet(page: Page, css: string) {
  await page.evaluate((body) => {
    let element = document.getElementById('omkv-custom-stylesheet') as HTMLStyleElement | null;
    if (!element) {
      element = document.createElement('style');
      element.id = 'omkv-custom-stylesheet';
    }
    document.head.appendChild(element);
    element.textContent = `@scope (.markdown-view) {\n${body}\n}`;
  }, css);
}

test.describe('Expanded Table visual inheritance', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openFixture(page);
  });

  test('carries Markdown typography, theme, and Table Density into the dialog and updates live', async ({
    page,
  }) => {
    const dialog = await openExpanded(page, 'Narrow A');
    const dialogView = dialog.locator('.markdown-view');
    const bodyView = page.locator('.markdown-view').first();

    // The copied table sits in a real Markdown-view context, themed like the body.
    await expect(dialogView).toHaveCount(1);
    expect(await dialogView.getAttribute('data-theme')).toBe(
      await bodyView.getAttribute('data-theme'),
    );
    expect(await dialogView.evaluate((element) => getComputedStyle(element).fontFamily)).toBe(
      await bodyView.evaluate((element) => getComputedStyle(element).fontFamily),
    );

    // Table Density is inherited, not snapshotted: changing it repaints the
    // open dialog's cells.
    const cell = dialog.getByRole('cell', { name: 'tiny' });
    const paddingFor = () =>
      cell.evaluate((element) => parseFloat(getComputedStyle(element).paddingTop));
    const mediumPadding = await paddingFor();
    await page.evaluate(() =>
      document.documentElement.setAttribute('data-table-density', 'large'),
    );
    await expect.poll(paddingFor).toBeGreaterThan(mediumPadding);
    const largePadding = await paddingFor();
    await page.evaluate(() =>
      document.documentElement.setAttribute('data-table-density', 'small'),
    );
    await expect.poll(paddingFor).toBeLessThan(largePadding);

    // Markdown typography is inherited live while the dialog stays open.
    await page.evaluate(() =>
      document.documentElement.style.setProperty('--markdown-size', '21px'),
    );
    await expect
      .poll(() => dialogView.evaluate((element) => getComputedStyle(element).fontSize))
      .toBe('21px');

    // A theme change repaints the dialog's theme context without closing it.
    await ensureDarkTheme(page);
    await expect(dialogView).toHaveAttribute('data-theme', 'dark');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('table')).toBeVisible();
    await expect(dialog).toContainText('tiny');
  });

  test('preserves column alignment and its rendered presentation from the body table', async ({
    page,
  }) => {
    const wrapper = page
      .locator('.markdown-view .table-wrapper')
      .filter({ hasText: 'Align center' })
      .first();
    const bodyCells = wrapper.locator('tbody td');
    const attributeOf = (cells: Locator) =>
      cells.evaluateAll((items) => items.map((item) => item.getAttribute('align')));
    const textAlignOf = (cells: Locator) =>
      cells.evaluateAll((items) => items.map((item) => getComputedStyle(item).textAlign));

    const bodyAttributes = await attributeOf(bodyCells);
    const bodyTextAligns = await textAlignOf(bodyCells);
    expect(bodyAttributes).toEqual(['left', 'center', 'right']);

    await wrapper.getByRole('button', { name: 'Expand table' }).click();
    const dialog = page.getByRole('dialog', { name: 'Expanded table' });
    await expect(dialog).toBeVisible();
    const dialogCells = dialog.locator('tbody td');

    expect(await attributeOf(dialogCells)).toEqual(bodyAttributes);
    expect(await textAlignOf(dialogCells)).toEqual(bodyTextAligns);
  });

  test('Custom Stylesheet visuals apply inside the dialog, stay out of the shell, and cannot defeat layout invariants', async ({
    page,
  }) => {
    // Representative user stylesheet: visual colors plus deliberate attempts
    // to stretch and nowrap the table and unstick the header.
    await injectCustomStylesheet(
      page,
      [
        ':scope th, :scope td { color: rgb(7, 123, 231) !important; border-color: rgb(5, 4, 3) !important; }',
        ':scope th { background-color: rgb(9, 8, 7) !important; }',
        ':scope th, :scope td { white-space: nowrap !important; }',
        ':scope table { width: 100% !important; max-width: none !important; table-layout: fixed !important; }',
        ':scope thead th { position: static !important; }',
        ':scope { position: fixed !important; inset: 0 !important; overflow: hidden !important; }',
      ].join('\n'),
    );

    // The scoped stylesheet must not reach application-shell elements.
    const shellColor = await page.evaluate(() => {
      const sentinel = document.createElement('div');
      sentinel.id = 'custom-css-shell-sentinel';
      sentinel.textContent = 'sentinel';
      document.body.appendChild(sentinel);
      const color = getComputedStyle(sentinel).color;
      sentinel.remove();
      return color;
    });
    expect(shellColor).not.toBe('rgb(7, 123, 231)');

    // Visual inheritance: custom colors reach the expanded table.
    const wide = await openExpanded(page, 'Wide one');
    const expandedCell = wide.getByRole('cell', { name: /This long sentence/ });
    expect(await expandedCell.evaluate((element) => getComputedStyle(element).color)).toBe(
      'rgb(7, 123, 231)',
    );
    expect(
      await expandedCell.evaluate((element) => getComputedStyle(element).borderColor),
    ).toBe('rgb(5, 4, 3)');
    expect(
      await wide
        .getByRole('columnheader')
        .first()
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    ).toBe('rgb(9, 8, 7)');

    // Structural invariants survive the custom rules: auto table layout,
    // normal wrapping, sticky headers, and the #58 width cap.
    const table = wide.getByRole('table');
    expect(await table.evaluate((element) => getComputedStyle(element).tableLayout)).toBe('auto');
    expect(await expandedCell.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe(
      'normal',
    );
    expect(
      await table
        .locator('thead th')
        .first()
        .evaluate((element) => getComputedStyle(element).position),
    ).toBe('sticky');

    const content = expandedContent(wide);
    const metrics = await scrollMetrics(content);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 2);

    const viewport = page.viewportSize()!;
    const dialogBox = await boxOf(wide);
    expect(dialogBox.x).toBeGreaterThanOrEqual(23);
    expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(viewport.width - 23);
    expect(Math.abs(dialogBox.width - (viewport.width - 48))).toBeLessThanOrEqual(2);

    const tableBox = await boxOf(table);
    const contentBox = await boxOf(content);
    expect(tableBox.width).toBeGreaterThan(contentBox.width - 48);
    const wrappedCellBox = await boxOf(expandedCell);
    expect(wrappedCellBox.height).toBeGreaterThan(40);

    // A narrow table remains intrinsic rather than filling the custom 100% width.
    await page.keyboard.press('Escape');
    await expect(wide).not.toBeVisible();
    const narrow = await openExpanded(page, 'Narrow A');
    const narrowTableBox = await boxOf(narrow.getByRole('table'));
    const narrowContentBox = await boxOf(expandedContent(narrow));
    expect(narrowTableBox.width).toBeLessThan(narrowContentBox.width - 8);
    expect(narrowTableBox.width).toBeLessThan(viewport.width / 2);

    // Unbreakable tokens still reach horizontal fallback scrolling.
    await page.keyboard.press('Escape');
    await expect(narrow).not.toBeVisible();
    const token = await openExpanded(page, 'Token kind');
    const tokenMetrics = await scrollMetrics(expandedContent(token));
    expect(tokenMetrics.scrollWidth).toBeGreaterThan(tokenMetrics.clientWidth + 20);

    // Tall tables still scroll vertically with the header stuck to the top.
    await page.keyboard.press('Escape');
    await expect(token).not.toBeVisible();
    const tall = await openExpanded(page, 'Tall one');
    const tallContent = expandedContent(tall);
    const tallContentBox = await boxOf(tallContent);
    const tallHeader = tall.getByRole('table').locator('thead th').first();
    await tallContent.evaluate((element) => {
      element.scrollTop = 400;
    });
    await expect
      .poll(async () => {
        const box = await tallHeader.boundingBox();
        return box ? Math.round(box.y) : 9999;
      })
      .toBeLessThanOrEqual(Math.round(tallContentBox.y + 2));
  });
});
