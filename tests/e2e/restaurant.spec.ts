import { expect, test } from '@playwright/test';
import { RESTAURANT } from '../fixtures/scenarios';

for (const profile of ['website', 'general'] as const) {
  test(`restaurant acceptance scenario reviews with source highlights (${profile})`, async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('source-input').fill(RESTAURANT);
    await page.getByTestId('profile-select').selectOption(profile);
    await page.getByTestId('analyze-button').click();

    await expect(page.getByTestId('verbatim-source')).toContainText('three-page website');
    // Highlights are the exact quotes of the review items: pages, features, owners, budget, date.
    const quotes = await page.getByTestId('source-highlight').allInnerTexts();
    expect(quotes.length).toBeGreaterThan(0);

    // Dark mode and the reservation widget are offered as possible requirements, not silently dropped.
    const labels = (await page.getByTestId('coverage-label').allInnerTexts()).map((t) => t.toLowerCase());
    expect(labels).toEqual(['dark mode', 'table reservation widget']);

    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-questions').click();
    const text = await page.getByTestId('output-preview').innerText();
    expect(text).toContain('Razorpay');
    expect(text.toLowerCase()).toContain('style you have in mind');
    expect(text.toLowerCase()).toContain('approving');
    expect(text.toLowerCase()).not.toContain('which date');
    if (profile === 'website') {
      expect(text).toContain('Who will supply the menu and prices?');
      expect(text).toContain('Which exact pages should be included at launch?');
    }
  });
}
