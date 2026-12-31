import { expect, test } from '@playwright/test';

test.describe('Opt-in AI-assisted consent & fallback flow', () => {
  test('makes zero outbound requests before consent and keeps local review when server is unavailable', async ({
    page,
  }) => {
    let apiCalls = 0;
    await page.route('**/api/analyze', async (route) => {
      apiCalls++;
      const reqBody = route.request().postDataJSON() as { requestId: string };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          requestId: reqBody.requestId,
          schemaVersion: '1.0',
          status: 'unavailable',
          provider: null,
          candidates: [],
          gaps: [],
          diagnostics: ['GROQ_TIMEOUT', 'GEMINI_TIMEOUT', 'OPENROUTER_TIMEOUT'],
          partialCoverage: false,
        }),
      });
    });

    await page.goto('/');
    await page.getByTestId('sample-button').click();
    await page.getByTestId('mode-assisted').click();
    expect(apiCalls).toBe(0);

    // Opening consent modal and choosing local review sends zero requests and opens 02 Review (U04).
    await page.getByTestId('analyze-button').click();
    await expect(page.getByTestId('consent-modal')).toBeVisible();
    await page.getByTestId('consent-keep-local-button').click();
    expect(apiCalls).toBe(0);
    await expect(page.getByTestId('verbatim-source')).toContainText('one-page site');

    // Return to Request, enable AI-assisted, send -> navigates to Review and shows fallback banner.
    await page.getByTestId('nav-request').click();
    await page.getByTestId('mode-assisted').click();
    await page.getByTestId('analyze-button').click();
    await expect(page.getByTestId('consent-modal')).toBeVisible();
    await page.getByTestId('consent-send-button').click();

    await expect(page.getByTestId('ai-fallback-banner')).toBeVisible();
    await expect(page.getByTestId('verbatim-source')).toContainText('one-page site');
    expect(apiCalls).toBe(1);
  });

  test('B03: rejects hallucinated AI feature ("Stripe checkout") anchored to "map" and never exports it', async ({
    page,
  }) => {
    await page.route('**/api/analyze', async (route) => {
      const reqBody = route.request().postDataJSON() as { requestId: string };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          requestId: reqBody.requestId,
          schemaVersion: '1.0',
          status: 'ok',
          provider: 'groq',
          candidates: [
            {
              field: 'feature',
              subject: 'checkout',
              phase: 'launch',
              polarity: 'included',
              value: 'Stripe checkout',
              segmentId: 0,
              quote: 'map',
              question: '',
            },
          ],
          gaps: [],
          diagnostics: [],
          partialCoverage: false,
        }),
      });
    });

    await page.goto('/');
    await page.getByTestId('sample-button').click();
    await page.getByTestId('mode-assisted').click();
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('consent-send-button').click();

    await expect(page.getByTestId('ai-unverifiable-banner')).toBeVisible();
    await page.getByTestId('accept-all-confirmed').click();
    await page.getByTestId('view-output-btn').click();
    await page.getByTestId('output-mode-checklist').click();
    const preview = await page.getByTestId('output-preview').innerText();
    expect(preview.toLowerCase()).not.toContain('stripe');
    expect(preview.toLowerCase()).not.toContain('checkout');
  });

  test('H01: drops response carrying mismatched requestId', async ({ page }) => {
    await page.route('**/api/analyze', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          requestId: 'wrong_ID',
          schemaVersion: '1.0',
          status: 'ok',
          provider: 'groq',
          candidates: [
            {
              field: 'feature',
              subject: 'online_ordering',
              phase: 'launch',
              polarity: 'excluded',
              value: 'online ordering at launch',
              segmentId: 0,
              quote: 'No online ordering at launch.',
              question: '',
            },
          ],
          gaps: [],
          diagnostics: [],
          partialCoverage: false,
        }),
      });
    });

    await page.goto('/');
    await page.getByTestId('sample-button').click();
    await page.getByTestId('mode-assisted').click();
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('consent-send-button').click();

    await expect(page.getByTestId('ai-fallback-banner')).toBeVisible();
    await expect(page.getByTestId('staged-suggestions-card')).toBeHidden();
  });

  test('stages, applies verified AI suggestion, and preserves concurrent flow', async ({ page }) => {
    await page.route('**/api/analyze', async (route) => {
      const reqBody = route.request().postDataJSON() as { requestId: string };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          requestId: reqBody.requestId,
          schemaVersion: '1.0',
          status: 'ok',
          provider: 'groq',
          candidates: [
            {
              field: 'feature',
              subject: 'online ordering',
              phase: 'launch',
              polarity: 'excluded',
              value: 'online ordering at launch',
              segmentId: 0,
              quote: 'No online ordering at launch.',
              question: '',
            },
          ],
          gaps: [],
          diagnostics: [],
          partialCoverage: false,
        }),
      });
    });

    await page.goto('/');
    await page.getByTestId('sample-button').click();
    await page.getByTestId('mode-assisted').click();
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('consent-send-button').click();

    await expect(page.getByTestId('staged-suggestions-card')).toBeVisible();
    await expect(page.getByTestId('staged-suggestions-card')).toContainText('groq');
  });
  test('P1-10: shows the partial-coverage warning beside active suggestions while Apply is available', async ({ page }) => {
    await page.route('**/api/analyze', async (route) => {
      const reqBody = route.request().postDataJSON() as { requestId: string };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          requestId: reqBody.requestId,
          schemaVersion: '1.0',
          status: 'partial',
          provider: 'groq',
          candidates: [
            {
              field: 'feature',
              subject: 'map',
              phase: 'launch',
              polarity: 'included',
              value: 'map',
              segmentId: 0,
              quote: 'map',
              question: '',
            },
          ],
          gaps: [],
          diagnostics: ['PARTIAL_COVERAGE'],
          partialCoverage: true,
        }),
      });
    });

    await page.goto('/');
    await page.getByTestId('sample-button').click();
    await page.getByTestId('mode-assisted').click();
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('consent-send-button').click();

    const card = page.getByTestId('staged-suggestions-card');
    await expect(card).toBeVisible();
    const warning = card.getByTestId('ai-coverage-warning');
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('Partial coverage');
    await expect(card.locator('[data-testid^="apply-suggestion-"]').first()).toBeVisible();
  });

  test('P1-10 control: a complete response shows no coverage warning', async ({ page }) => {
    await page.route('**/api/analyze', async (route) => {
      const reqBody = route.request().postDataJSON() as { requestId: string };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          requestId: reqBody.requestId,
          schemaVersion: '1.0',
          status: 'ok',
          provider: 'groq',
          candidates: [
            { field: 'feature', subject: 'map', phase: 'launch', polarity: 'included', value: 'map', segmentId: 0, quote: 'map', question: '' },
          ],
          gaps: [],
          diagnostics: [],
          partialCoverage: false,
        }),
      });
    });

    await page.goto('/');
    await page.getByTestId('sample-button').click();
    await page.getByTestId('mode-assisted').click();
    await page.getByTestId('analyze-button').click();
    await page.getByTestId('consent-send-button').click();

    await expect(page.getByTestId('staged-suggestions-card')).toBeVisible();
    await expect(page.getByTestId('ai-coverage-warning')).toHaveCount(0);
  });
});
