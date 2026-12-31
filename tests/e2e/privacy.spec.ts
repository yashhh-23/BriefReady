import { expect, test } from '@playwright/test';

test.describe('Privacy & untrusted content safety', () => {
  test('renders pasted HTML markup literally and makes no outbound requests carrying source text', async ({
    page,
  }) => {
    const marker = 'UNIQUE_PRIVACY_MARKER_94827';
    const outboundBodies: string[] = [];

    page.on('request', (req) => {
      const url = req.url();
      if (url.includes(marker)) outboundBodies.push(url);
      const body = req.postData();
      if (body && body.includes(marker)) outboundBodies.push(body);
    });

    await page.goto('/');
    await page.getByTestId('source-input').fill(`Show the literal text <b>SALE</b> on a landing page. Ref ${marker}.`);
    await page.getByTestId('analyze-button').click();

    await expect(page.getByTestId('verbatim-source')).toContainText('<b>SALE</b>');
    const boldCount = await page.locator('#verbatim-source-display b').count();
    expect(boldCount).toBe(0);
    expect(outboundBodies).toEqual([]);
  });
});
