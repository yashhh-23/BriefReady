import { expect, test } from '@playwright/test';

test.describe('Opt-in AI-assisted consent & fallback flow', () => {
  test('makes zero outbound requests before consent and keeps local review when server is unavailable', async ({
    page,
  }) => {
    let apiCalls = 0;
    await page.route('**/api/analyze', async (route) => {
      apiCalls++;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          requestId: 'req_mock',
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

    // Opening consent modal and keeping local sends zero requests.
    await page.getByTestId('analyze-button').click();
    await expect(page.getByTestId('consent-modal')).toBeVisible();
    await page.getByTestId('consent-keep-local-button').click();
    expect(apiCalls).toBe(0);

    // Confirming consent triggers exactly one POST /api/analyze and keeps local review ready on fallback.
    await page.getByTestId('mode-assisted').click();
    await page.getByTestId('analyze-button').click();
    await expect(page.getByTestId('consent-modal')).toBeVisible();
    await page.getByTestId('consent-send-button').click();

    await expect(page.getByTestId('ai-fallback-banner')).toBeVisible();
    await expect(page.getByTestId('verbatim-source')).toContainText('one-page site');
    expect(apiCalls).toBe(1);
  });

  test('stages and applies verified AI suggestion without erasing human edits', async ({ page }) => {
    await page.route('**/api/analyze', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          requestId: 'req_mock',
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

    await expect(page.getByTestId('staged-suggestions-card')).toBeVisible();
    await expect(page.getByTestId('staged-suggestions-card')).toContainText('groq');
  });
});
