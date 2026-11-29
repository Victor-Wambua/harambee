import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { inDays, signIn, signOut } from './helpers';

// The "Try this" path, end to end, in a real browser against the real Worker and a local gateway stub. The drive is made
// through the form (flow 1), then pledged to, paid, given cash, spent from, reported on and closed (flows 2 to 8).
test.describe.configure({ mode: 'serial' });

const hosts = new Set<string>();
const title = `E2E fund ${Date.now().toString(36)}`;
let driveUrl = '';
const desk = () => driveUrl.replace('/d/', '/desk/');

test.beforeEach(({ page }) => {
  page.on('request', (r) => hosts.add(new URL(r.url()).host));
});
test.afterAll(() => {
  mkdirSync('docs/evidence', { recursive: true });
  writeFileSync('docs/evidence/request-hosts.txt', `${[...hosts].sort().join('\n')}\n`);
});

test('1. the chair starts a drive from the form', async ({ page }) => {
  await signIn(page, 'Wanjiru Kariuki');
  await page.getByRole('link', { name: 'Start a drive' }).click();
  await page.getByRole('button', { name: 'School fees' }).click();
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Target (KES)').fill('50000');
  await page.getByLabel('Deadline').fill(inDays(20));
  await page.getByLabel('The till or number').fill('Till 123456 (test)');
  await page.getByLabel('Treasurer').selectOption({ label: 'Otieno Odhiambo' });
  await page.getByLabel('Secretary').selectOption({ label: 'Achieng Akinyi' });
  await page.getByLabel('Second signatory').selectOption({ label: 'Kamau Mwangi' });
  await page.getByRole('button', { name: 'Start the drive' }).click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await page.getByRole('link', { name: 'Public page' }).click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  driveUrl = new URL(page.url()).pathname;
  await expect(page.getByText('Unverified organiser')).toBeVisible();
});

test('2 to 4. a contributor pledges, then pays half by prompt and watches confirming turn to paid', async ({
  page,
}) => {
  await page.goto(driveUrl);
  await page.getByRole('link', { name: 'Pledge' }).click();
  await page.getByLabel('Amount (KES)').fill('2000');
  await page.getByLabel('I will pay by').fill(inDays(5));
  await page.getByLabel('Your M-Pesa number').fill('0712 345 678');
  await page.getByRole('button', { name: 'Make my pledge' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Your pledge is recorded' })).toBeVisible();
  await expect(page.getByText('Not paid yet')).toBeVisible();

  await page.getByRole('link', { name: 'Pay a different amount' }).click();
  await page.getByLabel('Amount (KES)').fill('1000');
  await page.getByLabel('Your M-Pesa number').fill('0712 345 678');
  await page.getByRole('button', { name: /Send the prompt for KES 1,000/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Check your phone' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Confirming' })).toBeVisible({ timeout: 20_000 }); // never "Paid" while the gateway is verifying
  await expect(page.getByRole('heading', { level: 1, name: 'Paid' })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Paid' })).toBeVisible({ timeout: 30_000 });
  // Rule 11: after Paid, the balance on the same screen is the new one.
  await expect(page.getByText('Still to pay on your pledge: KES 1,000.')).toBeVisible();
  await page.getByRole('link', { name: 'Open your receipt' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Receipt' })).toBeVisible();
  const code = (await page.locator('dd.mono').nth(1).textContent())!.trim();
  await page.getByRole('link', { name: 'Check a receipt' }).click();
  await page.getByLabel('Verify code').fill(code.toLowerCase());
  await page.getByRole('button', { name: 'Check the code' }).click();
  await expect(page.getByText('This receipt is genuine')).toBeVisible();
});

test('5. the treasurer records cash and it waits; the treasurer cannot approve it', async ({ page }) => {
  await signIn(page, 'Otieno Odhiambo');
  await page.goto(desk());
  await page.getByRole('link', { name: 'Record cash' }).click();
  await page.getByLabel('Amount (KES)').fill('3000');
  await page.getByLabel('Who gave it').fill('Church collection');
  await page.getByLabel('Counted by').selectOption({ label: 'Achieng Akinyi (Secretary)' });
  await page.getByRole('button', { name: 'Record it, for approval' }).click();
  await expect(page.getByText('Recorded. It waits for a second committee member.')).toBeVisible();
  await expect(page.getByText('Waiting for a second member')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(page.getByText('Nothing is waiting for you.')).toBeVisible();
  await signOut(page);
});

test('6. the second signatory approves it, and the treasurer proposes spending that a different member approves', async ({
  page,
}) => {
  await signIn(page, 'Kamau Mwangi');
  await page.goto(desk());
  await expect(page.getByRole('heading', { name: /Waiting for you \(1\)/ })).toBeVisible();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('dialog')).toContainText('cannot be undone');
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved.')).toBeVisible();
  await signOut(page);

  await signIn(page, 'Otieno Odhiambo');
  await page.goto(desk());
  await page.getByRole('link', { name: 'Propose spending' }).click();
  await page.getByLabel('Amount (KES)').fill('99999');
  await page.getByLabel('Who is paid').fill('Mwangaza bursar');
  await page.getByLabel('What it is for').fill('First-term fees');
  await page.getByLabel('Receipt or invoice number').fill('Receipt 1');
  await page.getByRole('button', { name: 'Propose it, for approval' }).click();
  await expect(page.getByText(/You cannot spend more than has been received/).first()).toBeVisible();
  await page.getByLabel('Amount (KES)').fill('1000');
  await page.getByRole('button', { name: 'Propose it, for approval' }).click();
  await expect(page.getByText('Proposed. It waits for a different committee member.')).toBeVisible();
  await signOut(page);

  await signIn(page, 'Wanjiru Kariuki');
  await page.goto(desk());
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved.')).toBeVisible();
});

test('7. the public ledger balances', async ({ page }) => {
  await page.goto(`${driveUrl}/ledger`);
  await expect(page.getByText('Reconciled')).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(3);
  // 1,000 by M-Pesa and 3,000 in cash are raised; 1,000 is spent; 3,000 is left.
  await expect(page.locator('dl.tally')).toContainText('KES 4,000');
  await expect(page.locator('dl.tally')).toContainText('KES 3,000');
});

test('8. the chair proposes closing, a different member approves, and the ledger freezes', async ({ page }) => {
  await signIn(page, 'Wanjiru Kariuki');
  await page.goto(desk());
  await page.getByRole('link', { name: 'Propose closing' }).click();
  await page.getByRole('button', { name: 'Propose closing, for approval' }).click();
  await expect(page.getByText('Proposed. A different committee member has to approve it.')).toBeVisible();
  await signOut(page);
  await signIn(page, 'Kamau Mwangi');
  await page.goto(desk());
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('This drive is closed. The ledger is frozen.')).toBeVisible();
  await page.goto(`${driveUrl}/ledger`);
  await expect(page.getByRole('heading', { name: 'Final report' })).toBeVisible();
  await page.goto(driveUrl);
  await expect(page.getByRole('link', { name: 'Pledge' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Pay now' })).toHaveCount(0);
});

test('no third-party host was contacted by any page', async () => {
  expect([...hosts].filter((h) => h !== 'localhost:8791')).toEqual([]);
});
