import { expect, test } from '@playwright/test';

test('the app shell opens offline after the first visit, says so, and recovers', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' });
  const page = await ctx.newPage();
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Harambee' })).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await ctx.setOffline(true);
  await page.reload();
  await expect(page.getByRole('link', { name: 'Harambee: Home' })).toBeVisible();
  await expect(page.getByText('You are offline.')).toBeVisible();
  await ctx.setOffline(false);
  await expect(page.getByText('You are offline.')).toHaveCount(0);
  await ctx.close();
});

test('the manifest and icons are installable', async ({ request }) => {
  const m = await (await request.get('/manifest.webmanifest')).json();
  expect(m).toMatchObject({ name: 'Harambee', display: 'standalone', start_url: '/' });
  for (const icon of m.icons) expect((await request.get(icon.src)).status()).toBe(200);
});
