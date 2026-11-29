import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { addCash, brokenFigures, freshDrive, memberId, pledgeAndPay, sampleDrives, signIn, uuid } from './helpers';

// Automated WCAG 2.2 AA checks (axe) on every view at 320 and 1440 px, light and dark. Zero serious or critical
// violations are allowed; anything minor is written down in docs/evidence/axe.json. Screen readers are not run here.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

interface Data {
  open: string;
  closed: string;
  fresh: string;
  pledgeId: string;
  receiptId: string;
  contributionId: string;
  code: string;
}
let data: Data;
const results: { view: string; width: number; scheme: string; serious: number; minor: string[] }[] = [];

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const { open, closed } = await sampleDrives();
  const d = await freshDrive('Accessibility check fund');
  await addCash(d, 5000);
  await d.treasurer.call('POST', `/api/d/${d.id}/cash`, {
    client_key: uuid(),
    amount: 700,
    given_by: 'Market stall',
    counted_by: await memberId(d, 'secretary'),
  });
  const paid = await pledgeAndPay(d.id);
  const receipt = (await (await fetch(`http://localhost:8791/api/pub/receipts/${paid.receiptId}`)).json()).data;
  data = { open, closed, fresh: d.id, ...paid, code: receipt.code };
});
test.afterAll(() => {
  mkdirSync('docs/evidence', { recursive: true });
  writeFileSync(
    'docs/evidence/axe.json',
    `${JSON.stringify({ tags: TAGS, runs: results.length, results }, null, 2)}\n`,
  );
});

async function audit(page: Page, view: string, width: number, scheme: string) {
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const serious = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  results.push({
    view,
    width,
    scheme,
    serious: serious.length,
    minor: r.violations.filter((v) => !serious.includes(v)).map((v) => `${v.id}: ${v.help}`),
  });
  expect(
    serious.map((v) => `${v.id} (${v.nodes.map((n) => n.target.join(' ')).join('; ')})`),
    `${view} ${width} ${scheme}`,
  ).toEqual([]);
}

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [320, 1440]) {
    test(`axe: every view at ${width}px, ${scheme}`, async ({ browser }) => {
      test.setTimeout(300_000);
      const ctx = await browser.newContext({
        viewport: { width, height: width < 600 ? 800 : 900 },
        colorScheme: scheme,
        serviceWorkers: 'block',
      });
      const page = await ctx.newPage();
      const visit = async (view: string, path: string, ready: () => Promise<unknown>) => {
        await page.goto(path);
        await ready();
        await audit(page, view, width, scheme);
      };
      const h1 = (name: string | RegExp) => () => page.getByRole('heading', { level: 1, name }).waitFor();

      await visit('home', '/', h1('Harambee'));
      await page.getByText('Details').first().click(); // the demo bar, opened
      await audit(page, 'home-demo-details', width, scheme);
      await visit('drive-open', `/d/${data.open}`, h1(/Mwangaza/));
      await visit('drive-closed', `/d/${data.closed}`, h1(/Kiambu/));
      await visit('pledge-form', `/d/${data.fresh}/pledge`, h1('Make a pledge'));
      await visit('pay-form', `/d/${data.fresh}/pay`, h1('Pay by M-Pesa prompt'));
      await visit('pledge-page', `/p/${data.pledgeId}`, h1('Your pledge'));
      await visit('pledge-page-new', `/p/${data.pledgeId}?new=1`, h1('Your pledge is recorded'));
      await visit('payment-paid', `/c/${data.contributionId}`, h1('Paid'));
      await visit('receipt', `/r/${data.receiptId}`, h1('Receipt'));
      await visit('verify', '/verify', h1('Check a receipt'));
      await visit('verify-result', `/verify/${data.code}`, () => page.getByText('This receipt is genuine').waitFor());
      await visit('verify-not-found', '/verify/ABCDE-FGHJK', () =>
        page.getByText('No receipt has that code').waitFor(),
      );
      await visit('ledger-open', `/d/${data.open}/ledger`, h1('Public ledger'));
      await visit('ledger-closed', `/d/${data.closed}/ledger`, () =>
        page.getByRole('heading', { name: 'Final report' }).waitFor(),
      );
      await visit('report', `/d/${data.open}/report`, h1('Report this drive'));
      await visit('not-found', '/nope', h1('Page not found'));
      await visit('sign-in', '/sign-in', h1('Committee sign in'));

      await page.goto(`/d/${data.fresh}/pay`);
      await page.getByRole('button', { name: /Send the prompt/ }).click();
      await page.getByText('Enter the amount in whole shillings').waitFor();
      await audit(page, 'pay-form-errors', width, scheme);

      await signIn(page, 'Otieno Odhiambo');
      await visit('desk-list', '/desk', h1('Your drives'));
      await visit('desk-treasurer', `/desk/${data.fresh}`, h1('Accessibility check fund'));
      await visit('cash-form', `/desk/${data.fresh}/cash`, h1('Record cash received'));
      await visit('spend-form', `/desk/${data.fresh}/spend`, h1('Propose spending'));
      await page.goto(`/desk/${data.fresh}/cash`);
      await page.getByRole('button', { name: 'Record it, for approval' }).click();
      await page.getByText('Enter the cash in whole shillings').waitFor();
      await audit(page, 'cash-form-errors', width, scheme);
      await page.getByRole('button', { name: 'Sign out' }).click();
      await signIn(page, 'Kamau Mwangi');
      await visit('desk-approver', `/desk/${data.fresh}`, () =>
        page.getByRole('heading', { name: /Waiting for you \(1\)/ }).waitFor(),
      );
      await page.getByRole('button', { name: 'Approve' }).first().click();
      await page.getByRole('dialog').waitFor();
      await audit(page, 'approve-dialog', width, scheme);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Sign out' }).click();
      await signIn(page, 'Wanjiru Kariuki');
      await visit('new-drive', '/desk/new', h1('Start a drive'));
      await visit('close-form', `/desk/${data.fresh}/close`, h1('Propose closing the drive'));
      await visit('desk-closed', `/desk/${data.closed}`, h1(/Kiambu/));

      await page.goto('/operator');
      await page.getByLabel('Operator token').fill('dev-operator-token-change-me');
      await page.getByRole('button', { name: 'Open the controls' }).click();
      await page.getByRole('heading', { name: 'Reset the demo' }).waitFor();
      await audit(page, 'operator', width, scheme);
      await ctx.close();
    });
  }
}

// Rule 10: no figure is split across lines at the narrowest widths, on the screens that carry the most figures.
for (const width of [320, 360]) {
  test(`no figure breaks across lines at ${width}px`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    for (const path of [
      '/',
      `/d/${data.open}`,
      `/d/${data.open}/ledger`,
      `/d/${data.closed}/ledger`,
      `/p/${data.pledgeId}`,
      `/r/${data.receiptId}`,
    ]) {
      await page.goto(path);
      await page.getByRole('heading', { level: 1 }).waitFor();
      await page.waitForTimeout(300);
      expect(await brokenFigures(page), `${path} at ${width}`).toEqual([]);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${path} scrolls sideways at ${width}`).toBeLessThanOrEqual(0);
    }
    await signIn(page, 'Otieno Odhiambo');
    await page.goto(`/desk/${data.open}`);
    await page.getByRole('heading', { level: 1 }).waitFor();
    expect(await brokenFigures(page), `desk at ${width}`).toEqual([]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(0);
    await ctx.close();
  });
}
