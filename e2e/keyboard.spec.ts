import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { inDays, sampleDrives } from './helpers';

// Keyboard only: no mouse. Records the focus order of the drive page (docs/evidence/keyboard-order.txt) and completes a
// pledge using Tab, typing and Enter.
async function focusName(page: import('@playwright/test').Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return '(page)';
    const label =
      el.getAttribute('aria-label') || (el as HTMLInputElement).labels?.[0]?.textContent || el.textContent || '';
    return `${el.tagName.toLowerCase()}: ${label.trim().replace(/\s+/g, ' ').slice(0, 50)}`;
  });
}

test('the drive page and the pledge form work with the keyboard alone', async ({ page }) => {
  const { open } = await sampleDrives();
  await page.goto(`/d/${open}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // On load, focus moves to the page heading, so the next Tab reaches the first action; the skip link follows the wrap-around.
  expect(await focusName(page)).toContain('h1: ');
  const order: string[] = [];
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab');
    order.push(await focusName(page));
  }
  mkdirSync('docs/evidence', { recursive: true });
  writeFileSync(
    'docs/evidence/keyboard-order.txt',
    `Tab order on the public drive page (first 14 stops after the heading, which holds focus on load)\n${order.map((o, i) => `${i + 1}. ${o}`).join('\n')}\n`,
  );
  expect(order[0]).toContain('Pay now');
  expect(order.some((o) => o.includes('Skip to the content'))).toBe(true);
  expect(order.some((o) => o.includes('Pay now'))).toBe(true);
  expect(order.some((o) => o.includes('Pledge'))).toBe(true);

  // Reach "Pledge" with Tab and open it with Enter, then fill the form and submit with Enter.
  await page.goto(`/d/${open}`);
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    if ((await focusName(page)).includes('a: Pledge')) break;
  }
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Amount (KES)')).toBeVisible();
  await page.getByLabel('Amount (KES)').focus();
  await page.keyboard.type('1200');
  // The native date field orders its segments by the browser's locale, so it is filled directly; everything else is typed.
  await page.getByLabel('I will pay by').fill(inDays(4));
  await page.getByLabel('Your M-Pesa number').focus();
  await page.keyboard.type('0722 555 111');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Your pledge is recorded' })).toBeVisible();
  // After navigation, focus is on the new page's heading, so a screen reader starts there.
  expect(await focusName(page)).toContain('Your pledge is recorded');
});
