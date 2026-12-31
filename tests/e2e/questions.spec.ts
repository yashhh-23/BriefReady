import { expect, test } from '@playwright/test';

async function openQuestionEditor(page: import('@playwright/test').Page, source: string) {
  await page.goto('/');
  await page.getByTestId('source-input').fill(source);
  await page.getByTestId('analyze-button').click();
  await page.getByTestId('view-output-btn').click();
  await page.getByTestId('output-mode-questions').click();
  await page.getByTestId('edit-reorder-toggle').click();
}

async function copied(page: import('@playwright/test').Page): Promise<string> {
  await page.getByTestId('copy-button').click();
  await expect(page.getByTestId('copy-success')).toBeVisible();
  return (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
}

test.describe('Grouped client questions', () => {
  test('hiding the combined map question removes it from the clipboard and restore brings back one', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openQuestionEditor(page, 'Build a website. No map. Include a map.');

    const mapQ = 'Your message both includes and excludes "map" for launch. Should it be included?';
    await expect(page.getByTestId('question-list').locator('input').first()).toHaveValue(mapQ);
    expect(await copied(page)).toBe(
      ['Questions for the client', `1. ${mapQ}`, '2. Which date should the site go live?', '3. What will you check before approving it?'].join('\n'),
    );

    await page.getByTestId('question-hide-0').click();
    expect(await copied(page)).toBe(
      ['Questions for the client', '1. Which date should the site go live?', '2. What will you check before approving it?'].join('\n'),
    );

    await page.getByTestId('hidden-questions-box').getByRole('button', { name: 'Restore' }).click();
    const text = await copied(page);
    expect(text.split('\n').filter((l) => l.includes('includes and excludes'))).toEqual([`1. ${mapQ}`]);
  });
});
