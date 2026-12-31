import { expect, test } from '@playwright/test';

async function analyze(page: import('@playwright/test').Page, source: string) {
  await page.goto('/');
  await page.getByTestId('source-input').fill(source);
  await page.getByTestId('analyze-button').click();
}

const SRC = 'Build a website with dark mode and a table reservation widget.';

test.describe('Coverage panel', () => {
  test('lists unmatched phrases, adds one as a reviewer item and ignores another', async ({ page }) => {
    await analyze(page, SRC);
    const panel = page.getByTestId('coverage-panel');
    await expect(panel).toContainText('2 possible requirements need review');
    await expect(panel).not.toContainText('%');
    const rows = page.getByTestId('coverage-item');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('dark mode');

    await rows.nth(0).getByTestId('coverage-view-source').click();
    await expect(page.getByTestId('source-highlight')).toHaveText('dark mode');

    await rows.nth(0).getByTestId('coverage-add').click();
    await expect(panel).toContainText('1 possible requirement needs review');
    await expect(page.getByText('Reviewer-added').first()).toBeVisible();

    await page.getByTestId('coverage-item').first().getByTestId('coverage-ignore').click();
    await expect(page.getByTestId('coverage-item')).toHaveCount(0);
    await expect(panel).toContainText('0 possible requirements need review');
    await panel.getByTestId('coverage-restore').click();
    await expect(page.getByTestId('coverage-item')).toHaveCount(1);
  });

  test('ignored phrases never reach the output', async ({ page }) => {
    await analyze(page, SRC);
    await page.getByTestId('coverage-item').first().getByTestId('coverage-ignore').click();
    await page.getByTestId('coverage-item').first().getByTestId('coverage-ignore').click();
    await page.getByTestId('accept-all-confirmed').click();
    await page.getByTestId('view-output-btn').click();
    const text = (await page.getByTestId('output-preview').innerText()).toLowerCase();
    expect(text).not.toContain('dark mode');
    expect(text).not.toContain('reservation');
  });

  test('Mark unclear and Exclude route through the manual path', async ({ page }) => {
    await analyze(page, SRC);
    await page.getByTestId('coverage-item').first().getByTestId('coverage-unclear').click();
    await expect(page.getByTestId('coverage-item')).toHaveCount(1);
    await page.getByTestId('coverage-item').first().getByTestId('coverage-exclude').click();
    await expect(page.getByTestId('coverage-panel')).toHaveCount(0);
  });

  test('shows nothing for a request with no unmatched phrases', async ({ page }) => {
    await analyze(page, 'We already have a dashboard.');
    await expect(page.getByTestId('coverage-item')).toHaveCount(0);
  });
});
