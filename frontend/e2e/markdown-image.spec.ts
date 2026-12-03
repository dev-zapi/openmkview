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
      await page.keyboard.press('Escape');
      await expect(preview).toBeHidden();
      await expect(screenshot).toBeFocused();

      await page.getByRole('link', { name: 'Linked screenshot' }).click();
      await expect(page).toHaveURL(/#destination$/);
      await expect(preview).toBeHidden();
      await page.getByRole('button', { name: 'Enlarge image: Linked screenshot' }).click();
      await expect(preview).toBeVisible();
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
