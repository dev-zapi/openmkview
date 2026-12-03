import { test, expect } from './fixtures';

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test.describe(reducedMotion, () => {

    test('fits and zooms Markdown images while preserving image links and the expanded table', async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width: 390, height: 760 });

      await page.route('**/api/files/content?*', async (route) => {
        const response = await route.fetch();
        const payload = await response.json();
        await route.fulfill({
          response,
          json: {
            ...payload,
            content: [
              '![Screenshot](screen.png)',
              '',
              '[![Linked screenshot](screen.png)](#destination)',
              '',
              '| Image |',
              '| --- |',
              '| ![Table screenshot](screen.png) |',
              '',
              '## Destination',
            ].join('\n'),
          },
        });
      });
      await page.route('**/api/files/raw?*', (route) => route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="100%" height="100%" fill="steelblue"/></svg>',
      }));

      await page.goto('/project/1/files/%2Fsrc%2Fpages%2Findex.md');
      const drawer = page.getByRole('dialog', { name: 'Navigation drawer' });
      if (await drawer.isVisible()) await page.keyboard.press('Escape');
      const preview = page.getByRole('dialog', { name: 'Image preview' });

      const screenshot = page.getByRole('button', { name: 'Enlarge image: Screenshot', exact: true });
      await screenshot.press('Enter');
      await expect(preview).toBeVisible();
      expect(await preview.evaluate((element) => getComputedStyle(element).animationName))
        .toBe(reducedMotion === 'reduce' ? 'none' : 'scaleIn');
      expect(await preview.evaluate((element) => getComputedStyle(element, '::backdrop').animationName))
        .toBe(reducedMotion === 'reduce' ? 'none' : 'fadeIn');
      const viewport = preview.locator('.image-content');
      const overflows = () => viewport.evaluate((el) => el.scrollWidth > el.clientWidth);
      await expect(preview.locator('img')).toHaveCSS('visibility', 'visible');
      await expect(preview.locator('.scale-value')).not.toHaveText('100%');
      expect(await overflows()).toBe(false);
      await preview.getByRole('button', { name: 'Zoom In' }).click();
      expect(await overflows()).toBe(true);
      await preview.getByRole('button', { name: 'Fit Window' }).click();
      expect(await overflows()).toBe(false);
      const bounds = await viewport.boundingBox();
      if (!bounds) throw new Error('Missing image viewport');
      const x = bounds.x + bounds.width / 2;
      const y = bounds.y + bounds.height / 2;
      const offset = () => viewport.evaluate((el) => el.scrollLeft);
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, -750);
      await expect.poll(offset).toBeGreaterThan(100);
      const zoomedOffset = await offset();
      await page.mouse.down();
      await page.mouse.move(x - 75, y - 50, { steps: 4 });
      await expect.poll(offset).toBeGreaterThan(zoomedOffset + 60);
      await page.mouse.up();
      await expect(viewport).not.toHaveClass(/image-content-dragging/);
      await page.mouse.wheel(0, 1000);
      await expect.poll(overflows).toBe(false);

      await page.keyboard.press('Escape');
      await expect(preview).toBeHidden();
      await expect(screenshot).toBeFocused();

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('link', { name: 'Linked screenshot' }).click();
      await expect(page).toHaveURL(/#destination$/);
      await expect(preview).toBeHidden();
      await page.getByRole('button', { name: 'Enlarge image: Linked screenshot' }).click();
      await expect(preview).toBeVisible();
      await expect.poll(async () => (await preview.boundingBox())?.width).toBe(1424);
      await preview.getByRole('button', { name: 'Close', exact: true }).click();

      await page.getByRole('button', { name: 'Expand table' }).click();
      const table = page.getByRole('dialog', { name: 'Expanded table' });
      const image = table.getByRole('button', { name: 'Enlarge image: Table screenshot' });
      await image.click();
      await expect(preview).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(preview).toBeHidden();
      await expect(table).toBeVisible();
      await expect(image).toBeFocused();
    });
  });
}
