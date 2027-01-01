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
    const scopeQs = [
      'Is this a single page or a multi-page site, and which pages are essential?',
      'What must visitors be able to do at launch?',
      'Who will supply the final copy and images?',
    ];
    await expect(page.getByTestId('question-list').locator('input').first()).toHaveValue(mapQ);
    expect(await copied(page)).toBe(
      [
        'Questions for the client',
        `1. ${mapQ}`,
        `2. ${scopeQs[0]}`,
        `3. ${scopeQs[1]}`,
        `4. ${scopeQs[2]}`,
        '5. Which date should the site go live?',
        '6. What will you check before approving it?',
      ].join('\n'),
    );

    await page.getByTestId('question-hide-0').click();
    expect(await copied(page)).toBe(
      [
        'Questions for the client',
        `1. ${scopeQs[0]}`,
        `2. ${scopeQs[1]}`,
        `3. ${scopeQs[2]}`,
        '4. Which date should the site go live?',
        '5. What will you check before approving it?',
      ].join('\n'),
    );

    await page.getByTestId('hidden-questions-box').getByRole('button', { name: 'Restore' }).click();
    const text = await copied(page);
    expect(text.split('\n').filter((l) => l.includes('includes and excludes'))).toEqual([`1. ${mapQ}`]);
  });

  test('competing page counts: one question, clipboard after edit, hide and restore', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openQuestionEditor(page, 'Build a website. Three pages at launch. Five pages at launch.');

    const pagesQ =
      'Which page count applies to the site at launch: "Three pages" or "Five pages"? Please give the exact count if it is a different one.';
    await expect(page.getByTestId('question-list').locator('input').first()).toHaveValue(pagesQ);
    const first = await copied(page);
    expect(first.split('\n')).toContain(`1. ${pagesQ}`);
    expect(first.match(/Which page count/g)).toHaveLength(1);

    await page.getByTestId('question-list').locator('input').first().fill('Is it three or five pages?');
    const edited = await copied(page);
    expect(edited).toContain('1. Is it three or five pages?');
    expect(edited).not.toContain('Which page count');

    await page.getByTestId('question-hide-0').click();
    const hidden = await copied(page);
    expect(hidden).not.toContain('three or five');

    await page.getByTestId('hidden-questions-box').getByRole('button', { name: 'Restore' }).click();
    const restored = await copied(page);
    expect(restored.match(/three or five/g)).toHaveLength(1);
  });

  test('mixed-currency budgets ask which currency applies and copy it once', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openQuestionEditor(page, 'Build a website. Budget is INR 50000. Budget is USD 800.');
    const q = 'The budget is stated in more than one currency: "INR 50000" and "USD 800". Which currency applies, and what is the amount?';
    // Confirmed budgets are not open gaps, so the currency question follows the gap questions.
    await expect(page.getByTestId('question-row-2').locator('input')).toHaveValue(q);
    expect((await copied(page)).split('\n')).toContain(`3. ${q}`);
    await page.getByTestId('question-hide-2').click();
    expect(await copied(page)).not.toContain('more than one currency');
    await page.getByTestId('hidden-questions-box').getByRole('button', { name: 'Restore' }).click();
    expect((await copied(page)).match(/more than one currency/g)).toHaveLength(1);
  });
});
