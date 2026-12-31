import { expect, test, type Page } from '@playwright/test';
import { RESTAURANT } from '../fixtures/scenarios';

async function noHorizontalOverflow(page: Page, where: string) {
  const overflow = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    body: document.body.scrollWidth - document.documentElement.clientWidth,
  }));
  expect(overflow.doc, `${where}: document overflows horizontally`).toBeLessThanOrEqual(0);
  expect(overflow.body, `${where}: body overflows horizontally`).toBeLessThanOrEqual(0);
}

for (const width of [320, 390]) {
  test(`mobile layout at ${width}px has no horizontal overflow in any view`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await noHorizontalOverflow(page, 'request');
    await page.getByTestId('source-input').fill(RESTAURANT);
    await page.getByTestId('analyze-button').click();
    // Mobile review is a list first: the decisions, then one decision expanded, then its source quote.
    await expect(page.getByTestId('decision-list')).toBeVisible();
    await noHorizontalOverflow(page, 'review list');
    await page.locator('.decision-row-btn').first().click();
    await noHorizontalOverflow(page, 'review item');
    await page.getByRole('button', { name: 'View quote' }).first().click();
    await expect(page.getByTestId('verbatim-source')).toBeVisible();
    await noHorizontalOverflow(page, 'review source');
    await page.getByTestId('return-to-item').click();
    await page.getByTestId('view-output-btn').click();
    for (const mode of ['questions', 'brief', 'checklist']) {
      await page.getByTestId(`output-mode-${mode}`).click();
      await noHorizontalOverflow(page, `output ${mode}`);
    }
    await page.getByTestId('nav-request').click();
    await page.getByTestId('privacy-button').click();
    await expect(page.getByTestId('privacy-modal')).toBeVisible();
    await noHorizontalOverflow(page, 'privacy dialog');
    const card = await page.locator('.modal-card').boundingBox();
    expect(card!.x).toBeGreaterThanOrEqual(0);
    expect(card!.x + card!.width).toBeLessThanOrEqual(width);
  });
}

test.describe('keyboard and dialog focus', () => {
  test('privacy dialog opens from the keyboard, traps Tab and restores focus on Escape', async ({ page }) => {
    await page.goto('/');
    const trigger = page.getByTestId('privacy-button');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByTestId('privacy-modal');
    await expect(dialog).toBeVisible();
    const inDialog = () => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
    expect(await inDialog()).toBe(true);
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      expect(await inDialog()).toBe(true);
    }
    await page.keyboard.press('Shift+Tab');
    expect(await inDialog()).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('consent dialog traps focus and returns it to the Analyze button when closed', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('sample-button').click();
    await page.getByTestId('mode-assisted').click();
    const analyze = page.getByTestId('analyze-button');
    await analyze.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByTestId('consent-modal');
    await expect(dialog).toBeVisible();
    const inDialog = () => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
    expect(await inDialog()).toBe(true);
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('Tab');
      expect(await inDialog()).toBe(true);
    }
    await page.keyboard.press('Shift+Tab');
    expect(await inDialog()).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(analyze).toBeFocused();
  });

  test('the main journey is reachable by keyboard alone', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('source-input').fill('Build a one-page site with a map.');
    const analyze = page.getByTestId('analyze-button');
    await analyze.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('verbatim-source')).toBeVisible();
    const view = page.getByTestId('view-output-btn');
    await view.focus();
    await expect(view).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('output-preview')).toBeVisible();
  });
});
