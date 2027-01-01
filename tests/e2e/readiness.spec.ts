import { expect, test } from '@playwright/test';

const CAFE_FOLLOWUP =
  'Build a one-page site for our café with a menu and a map. We’ll send the photos. Make it modern and launch ASAP. No online ordering at launch.\n\nI’ll send the menu. Go live on 12 March 2027.';

test.describe('Round 2 readiness review journeys', () => {
  test('café follow-up answers the launch date once, and withdrawing it restores one open question', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await page.getByTestId('source-input').fill(CAFE_FOLLOWUP);
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('accept-all-confirmed').click();
    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-combined').click();

    const preview = await page.getByTestId('output-preview').innerText();
    expect(preview).toContain('Launch: 12 March 2027');
    expect(preview.toLowerCase()).not.toContain('launch date: to be confirmed');
    expect(preview).not.toContain('Which date should the site go live?');

    // Now withdraw the date and confirm it disappears from confirmed details and restores one date question.
    await page.getByTestId('nav-request').click();
    await page.getByTestId('source-input').fill(`${CAFE_FOLLOWUP} Ignore that date, we have not decided yet.`);
    await page.getByTestId('rerun-review-banner').click();
    await page.getByTestId('accept-all-confirmed').click();
    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-combined').click();

    const afterWithdraw = await page.getByTestId('output-preview').innerText();
    const detailsSection = afterWithdraw.split('Out of scope')[0] ?? '';
    const outOfScopeSection = (afterWithdraw.split('Out of scope')[1] ?? '').split('To be confirmed')[0] ?? '';
    expect(detailsSection).not.toContain('12 March 2027');
    expect(outOfScopeSection.toLowerCase()).not.toContain('ignore that date');
    expect(afterWithdraw).toContain('launch date: To be confirmed');
    expect(afterWithdraw).toContain('You mentioned "12 March 2027" and later withdrew that date. Which date should the site go live?');
  });

  test('official vague website example surfaces all four core questions including "quickly"', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('source-input').fill('Build a modern website quickly.');
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-questions').click();

    const lines = (await page.getByTestId('output-preview').innerText()).split('\n').map((l) => l.trim()).filter(Boolean);
    expect(lines.slice(1, 5)).toEqual([
      'Is this a single page or a multi-page site, and which pages are essential?',
      'What must visitors be able to do at launch?',
      'Who will supply the final copy and images?',
      'What launch date does "quickly" mean?',
    ]);
  });
});
