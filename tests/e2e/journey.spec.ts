import { expect, test } from '@playwright/test';

test.describe('Core user journey (3-view workspace)', () => {
  test('loads café example, inspects highlight, confirms evidence, copies exact preview', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');

    // 01 Request -> load café example -> Review request
    await page.getByTestId('sample-button').click();
    await page.getByTestId('analyze-button').click();

    // 02 Review
    await expect(page.getByTestId('verbatim-source')).toContainText('one-page site');
    await expect(page.getByTestId('source-highlight')).toBeVisible();

    // Switch to 03 Output -> Deliverables tab blocked before approval
    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-checklist').click();
    await expect(page.getByTestId('copy-blocked-reason')).toBeVisible();
    await expect(page.getByTestId('copy-button')).toBeDisabled();

    // Go back to 02 Review and confirm all evidence-backed items
    await page.getByTestId('back-to-review-btn').click();
    await page.getByTestId('accept-all-confirmed').click();

    // 03 Output -> Deliverables now ready and excludes online ordering from tasks
    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-checklist').click();
    const previewText = await page.getByTestId('output-preview').innerText();
    expect(previewText.toLowerCase()).toContain('one-page site');
    expect(previewText.toLowerCase()).not.toMatch(/- \[ \] .*online ordering/);

    await page.getByTestId('copy-button').click();
    await expect(page.getByTestId('copy-success')).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied.replace(/\r\n/g, '\n')).toBe(previewText.replace(/\r\n/g, '\n'));

    // Edit source -> stale banner blocks copying -> Cancel restores enabled copy
    await page.getByTestId('nav-request').click();
    await page.getByTestId('source-input').fill('Changed source text.');
    await expect(page.getByTestId('stale-banner')).toBeVisible();
    await page.getByTestId('nav-output').click();
    await expect(page.getByTestId('copy-button')).toBeDisabled();

    await page.getByTestId('nav-request').click();
    await page.getByTestId('cancel-source-change').click();
    await expect(page.getByTestId('stale-banner')).toBeHidden();
    await page.getByTestId('nav-output').click();
    await expect(page.getByTestId('copy-button')).toBeEnabled();
  });
});

test.describe('Reversible reanalysis (deadline-only change)', () => {
  const BASE = 'Build a website with dark mode and a map. Budget is INR 150000. Launch by 15 February 2027.';
  const CHANGED = 'Build a website with dark mode and a map. Budget is INR 150000. Launch by 15 March 2027.';

  test('stale blocking, cancel change, rerun and whole-review undo', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    await page.getByTestId('source-input').fill(BASE);
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('accept-all-confirmed').click();
    await expect(page.getByTestId('undo-review-bar')).toBeHidden();
    await page.getByTestId('nav-request').click();

    // Change only the deadline: stale, outputs blocked, the approvals at stake are counted.
    await page.getByTestId('source-input').fill(CHANGED);
    await expect(page.getByTestId('stale-banner')).toBeVisible();
    await expect(page.getByTestId('reset-impact')).toContainText(/Re-running resets \d+ approvals?/);
    await page.getByTestId('nav-output').click();
    await expect(page.getByTestId('copy-button')).toBeDisabled();

    // Cancel change restores the text and the approvals.
    await page.getByTestId('nav-request').click();
    await page.getByTestId('cancel-source-change').click();
    await expect(page.getByTestId('source-input')).toHaveValue(BASE);
    await expect(page.getByTestId('stale-banner')).toBeHidden();
    await expect(page.getByTestId('undo-review-bar')).toBeHidden();

    // Rerun with the new deadline: approvals reset, undo offered.
    await page.getByTestId('source-input').fill(CHANGED);
    await page.getByTestId('rerun-review-banner').click();
    await expect(page.getByTestId('verbatim-source')).toContainText('15 March 2027');
    await expect(page.getByTestId('undo-review-bar')).toBeVisible();

    // Edit the new review, then undo asks before discarding that work.
    await page.getByTestId('accept-all-confirmed').click();
    await page.getByTestId('undo-review-button').click();
    await expect(page.getByTestId('undo-review-confirm')).toBeVisible();
    await page.getByTestId('undo-review-keep').click();
    await expect(page.getByTestId('verbatim-source')).toContainText('15 March 2027');
    await page.getByTestId('undo-review-button').click();
    await page.getByTestId('undo-review-yes').click();

    // The earlier source and its approvals are back together, and copying works.
    await expect(page.getByTestId('verbatim-source')).toContainText('15 February 2027');
    await expect(page.getByTestId('undo-review-bar')).toBeHidden();
    await page.getByTestId('view-output-btn').click();
    await expect(page.getByTestId('copy-button')).toBeEnabled();
  });
});
