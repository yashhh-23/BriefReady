import { expect, test } from '@playwright/test';

test.describe('Client Response Simulator', () => {
  test('hypothetical preview leaves review, storage and network untouched on discard', async ({ page }) => {
    let apiCalls = 0;
    await page.route('**/api/**', async (route) => {
      apiCalls++;
      await route.abort();
    });

    await page.goto('/');
    await page.getByTestId('sample-button').click();
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('accept-all-confirmed').click();
    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-questions').click();
    const before = await page.getByTestId('output-preview').innerText();

    await page.getByTestId('edit-reorder-toggle').click();
    await page.getByTestId('question-preview-0').click();
    await expect(page.getByTestId('answer-preview-panel-0')).toBeVisible();
    await expect(page.getByTestId('answer-preview-apply-0')).toBeDisabled();

    // Empty input shows validation error.
    await page.getByTestId('answer-preview-run-0').click();
    await expect(page.getByTestId('answer-preview-error-0')).toBeVisible();

    // Hypothetical reply shows diff but keeps Apply disabled.
    await page.getByTestId('answer-preview-input-0').fill('I’ll send the menu by 10 March 2027.');
    await page.getByTestId('answer-preview-run-0').click();
    await expect(page.getByTestId('answer-diff-0')).toBeVisible();
    await expect(page.getByTestId('diff-resolved')).toBeVisible();
    await expect(page.getByTestId('answer-preview-apply-0')).toBeDisabled();

    // Discard restores focus and leaves output untouched.
    await page.getByTestId('answer-preview-discard-0').click();
    await expect(page.getByTestId('answer-preview-panel-0')).toBeHidden();
    await expect(page.getByTestId('question-preview-0')).toBeFocused();
    expect(await page.getByTestId('output-preview').innerText()).toBe(before);
    expect(apiCalls).toBe(0);
  });

  test('actual client reply applies atomically with confirmation and supports undo', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('sample-button').click();
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('accept-all-confirmed').click();
    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-questions').click();
    await page.getByTestId('edit-reorder-toggle').click();

    await page.getByTestId('question-preview-0').click();
    await page.getByTestId('answer-mode-actual-0').click();
    await page.getByTestId('answer-preview-input-0').fill('I’ll send the menu by 10 March 2027.');
    await page.getByTestId('answer-preview-run-0').click();

    // Apply stays disabled until reviewer explicitly confirms it came from the client.
    await expect(page.getByTestId('answer-preview-apply-0')).toBeDisabled();
    await page.getByTestId('answer-confirm-client-0').check();
    await expect(page.getByTestId('answer-preview-apply-0')).toBeEnabled();
    await page.getByTestId('answer-preview-apply-0').click();

    await page.getByTestId('back-to-review-btn').click();
    await expect(page.getByTestId('verbatim-source')).toContainText('I’ll send the menu by 10 March 2027.');
    await expect(page.getByTestId('undo-review-bar')).toBeVisible();

    await page.getByTestId('accept-all-confirmed').click();
    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-combined').click();
    const after = await page.getByTestId('output-preview').innerText();
    expect(after).toContain('Client supplies menu');
    expect(after).toContain('10 March 2027');
    expect(after).toContain('launch date: To be confirmed');

    // Undo restores prior source without the appended reply.
    await page.getByTestId('back-to-review-btn').click();
    await page.getByTestId('undo-review-button').click();
    await page.getByTestId('undo-review-yes').click();
    await expect(page.getByTestId('verbatim-source')).not.toContainText('10 March 2027');
  });
});
