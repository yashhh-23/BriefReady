import { expect, test } from '@playwright/test';

test.describe('Recovery & accessibility', () => {
  test('shows selectable manual copy fallback when clipboard access is denied', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new DOMException('Permission denied', 'NotAllowedError');
          },
        },
      });
    });

    await page.goto('/');
    await page.getByTestId('sample-button').click();
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('accept-all-confirmed').click();
    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-checklist').click();
    await page.getByTestId('copy-button').click();

    await expect(page.getByTestId('copy-fallback')).toBeVisible();
    const fallbackVal = await page.getByTestId('manual-copy-textarea').inputValue();
    const previewVal = await page.getByTestId('output-preview').innerText();
    expect(fallbackVal.replace(/\r\n/g, '\n')).toBe(previewVal.replace(/\r\n/g, '\n'));
  });

  test('blocks empty input and >10,000 code points without silent truncation', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('source-input').fill('\u200B   \t\n');
    await page.getByTestId('analyze-button').click();
    await expect(page.getByTestId('intake-error')).toBeVisible();

    await page.getByTestId('source-input').fill('a'.repeat(10_001));
    await page.getByTestId('analyze-button').click();
    await expect(page.getByTestId('intake-error')).toContainText('10,001');
  });

  test('cancelling new request keeps all work intact', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('sample-button').click();
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('clear-button').click();
    await expect(page.getByTestId('confirm-clear')).toBeVisible();
    await page.getByTestId('confirm-clear-cancel').click();
    await expect(page.getByTestId('verbatim-source')).toContainText('café');
  });
});
