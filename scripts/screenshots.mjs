// Renders docs/screenshots from a local run against the gateway stub: the public pages at every width of the device matrix,
// in light and dark, and the states and committee screens at a phone and a desktop width. PNGs stay under 400 KB.
// Run: npm run screenshots   (starts the stub and a Worker, seeds the sample drives, nothing leaves this machine)
import { mkdirSync, rmSync } from 'node:fs';
import { chromium } from '@playwright/test';

const BASE = 'http://localhost:8791';
const OUT = 'docs/screenshots';
const WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920];
const MAX = 400 * 1024;
const PINS = { usr_wanjiru: '246810', usr_otieno: '135792', usr_kamau: '975318' };
const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

class Api {
  cookies = new Map();
  csrf = '';
  async call(method, path, body) {
    const h = {};
    if (this.cookies.size) h.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf) h['X-CSRF-Token'] = this.csrf;
    const res = await fetch(BASE + path, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const i = pair.indexOf('=');
      this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  async login(id) {
    const r = await this.call('POST', '/api/auth/login', { user_id: id, pin: PINS[id] });
    this.csrf = r.body.data.csrf;
    return this;
  }
}

const drives = (await (await fetch(`${BASE}/api/pub/drives`)).json()).data;
const open = drives.find((d) => d.status === 'open').id;
const closed = drives.find((d) => d.status === 'closed').id;

// A drive with a waiting cash entry, a pledge and a paid payment, so every screen has something on it.
const chair = await new Api().login('usr_wanjiru');
const made = await chair.call('POST', '/api/drives', {
  client_key: crypto.randomUUID(),
  title: 'Bursary fund (screenshots)',
  purpose: 'Fees for students. Invented for the screenshots.',
  occasion: 'school_fees',
  target: 80000,
  deadline: inDays(20),
  payoutKind: 'till',
  payoutLabel: 'Till 123456 (demo)',
  committee: { chair: 'usr_wanjiru', treasurer: 'usr_otieno', secretary: 'usr_achieng', signatory: 'usr_kamau' },
});
const fresh = made.body.data.id;
const treasurer = await new Api().login('usr_otieno');
const members = (await treasurer.call('GET', `/api/d/${fresh}/desk`)).body.data.committee;
const secretary = members.find((m) => m.role === 'secretary').member_id;
await treasurer.call('POST', `/api/d/${fresh}/cash`, {
  client_key: crypto.randomUUID(),
  amount: 700,
  given_by: 'Market stall',
  counted_by: secretary,
});
const pub = new Api();
const plg = await pub.call('POST', `/api/pub/drives/${fresh}/pledges`, {
  client_key: crypto.randomUUID(),
  amount: 2000,
  promise_date: inDays(5),
  phone: '0712000111',
  show_name: false,
});
const pledgeId = plg.body.data.id;
const pay = await pub.call('POST', `/api/pub/drives/${fresh}/pay`, {
  checkout_key: crypto.randomUUID(),
  phone: '0712000111',
  amount: 1000,
  pledge_id: pledgeId,
});
let receiptId = null;
for (let i = 0; i < 40 && !receiptId; i++) {
  const v = await pub.call('GET', `/api/pub/contributions/${pay.body.data.id}`);
  receiptId = v.body.data.receipt_id;
  if (!receiptId) await new Promise((r) => setTimeout(r, 1000));
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM || process.env.CHROME_PATH || undefined,
});
let count = 0;
let phoneSeq = Math.floor(Math.random() * 1000);

async function shot(page, name) {
  let clip;
  let buf = await page.screenshot({ fullPage: true });
  let height = (await page.evaluate(() => document.documentElement.scrollHeight)) | 0;
  const width = page.viewportSize().width;
  while (buf.length > MAX && height > 600) {
    height = Math.floor(height * 0.75);
    clip = { x: 0, y: 0, width, height };
    buf = await page.screenshot({ fullPage: true, clip });
  }
  const { writeFileSync } = await import('node:fs');
  writeFileSync(`${OUT}/${name}.png`, buf);
  count++;
}

async function context(width, scheme, signedAs = null) {
  const ctx = await browser.newContext({
    viewport: { width, height: width < 600 ? 800 : 900 },
    colorScheme: scheme,
    serviceWorkers: 'block',
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  if (signedAs) {
    await page.goto(`${BASE}/sign-in`);
    await page.getByRole('radio', { name: new RegExp(signedAs) }).check();
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('link', { name: 'Committee', exact: true }).waitFor();
  }
  return { ctx, page };
}

async function visit(page, path, ready) {
  await page.goto(BASE + path);
  await ready(page);
  await page.waitForTimeout(250);
}
const h1 = (name) => (p) => p.getByRole('heading', { level: 1, name }).waitFor();

for (const scheme of ['light', 'dark']) {
  // The public pages at every width.
  for (const width of WIDTHS) {
    const { ctx, page } = await context(width, scheme);
    await visit(page, `/d/${open}`, h1(/Mwangaza/));
    await shot(page, `drive-${width}-${scheme}`);
    await visit(page, `/d/${open}/ledger`, h1('Public ledger'));
    await shot(page, `ledger-${width}-${scheme}`);
    await visit(page, `/d/${fresh}/pay`, h1('Pay by M-Pesa prompt'));
    await shot(page, `pay-${width}-${scheme}`);
    await ctx.close();
  }
  // States and committee screens at a phone and a desktop width.
  for (const width of [390, 1440]) {
    const { ctx, page } = await context(width, scheme);
    await visit(page, '/', h1('Harambee'));
    await shot(page, `home-${width}-${scheme}`);
    await page.getByText('Details').first().click();
    await shot(page, `home-details-${width}-${scheme}`);
    await visit(page, `/d/${closed}`, h1(/Kiambu/));
    await shot(page, `drive-closed-${width}-${scheme}`);
    await visit(page, `/d/${closed}/ledger`, (p) => p.getByRole('heading', { name: 'Final report' }).waitFor());
    await shot(page, `ledger-closed-${width}-${scheme}`);
    await visit(page, `/d/${fresh}/pledge`, h1('Make a pledge'));
    await page.getByRole('button', { name: 'Make my pledge' }).click();
    await page
      .getByText('Enter the pledge in whole shillings')
      .waitFor()
      .catch(() => undefined);
    await shot(page, `pledge-errors-${width}-${scheme}`);
    await visit(page, `/p/${pledgeId}?new=1`, h1('Your pledge is recorded'));
    await shot(page, `pledge-made-${width}-${scheme}`);
    await visit(page, `/c/${pay.body.data.id}`, h1('Paid'));
    await shot(page, `payment-paid-${width}-${scheme}`);
    await visit(page, `/r/${receiptId}`, h1('Receipt'));
    await shot(page, `receipt-${width}-${scheme}`);
    await visit(page, '/verify', h1('Check a receipt'));
    await shot(page, `verify-${width}-${scheme}`);
    await visit(page, '/sign-in', h1('Committee sign in'));
    await shot(page, `sign-in-${width}-${scheme}`);
    await visit(page, '/nope', h1('Page not found'));
    await shot(page, `not-found-${width}-${scheme}`);
    // A live prompt: the waiting state, then the "confirming" state the gateway holds before it calls a payment paid.
    await visit(page, `/d/${fresh}/pay`, h1('Pay by M-Pesa prompt'));
    await page.getByLabel('Amount (KES)').fill('500');
    await page.getByLabel('Your M-Pesa number').fill(`07${String(33000000 + ++phoneSeq * 7919).slice(0, 8)}`);
    await page.getByRole('button', { name: /Send the prompt/ }).click();
    await h1('Check your phone')(page).catch(async (e) => {
      console.error(await page.locator('main').innerText());
      throw e;
    });
    await shot(page, `payment-waiting-${width}-${scheme}`);
    await h1('Confirming')(page);
    await shot(page, `payment-confirming-${width}-${scheme}`);
    await ctx.close();

    let s = await context(width, scheme, 'Otieno Odhiambo');
    await visit(s.page, '/desk', h1('Your drives'));
    await shot(s.page, `desk-list-${width}-${scheme}`);
    await visit(s.page, `/desk/${fresh}`, h1('Bursary fund (screenshots)'));
    await shot(s.page, `desk-treasurer-${width}-${scheme}`);
    await visit(s.page, `/desk/${fresh}/cash`, h1('Record cash received'));
    await shot(s.page, `cash-form-${width}-${scheme}`);
    await visit(s.page, `/desk/${fresh}/spend`, h1('Propose spending'));
    await shot(s.page, `spend-form-${width}-${scheme}`);
    await s.ctx.close();

    s = await context(width, scheme, 'Kamau Mwangi');
    await visit(s.page, `/desk/${fresh}`, (p) => p.getByRole('heading', { name: /Waiting for you/ }).waitFor());
    await shot(s.page, `desk-approver-${width}-${scheme}`);
    await s.page.getByRole('button', { name: 'Approve' }).first().click();
    await s.page.getByRole('dialog').waitFor();
    await shot(s.page, `approve-dialog-${width}-${scheme}`);
    await s.ctx.close();

    s = await context(width, scheme, 'Wanjiru Kariuki');
    await visit(s.page, '/desk/new', h1('Start a drive'));
    await shot(s.page, `new-drive-${width}-${scheme}`);
    await s.ctx.close();
  }
}
// An in-app browser (a link opened inside a chat or social app): narrow, short, mobile user agent, no install prompt.
for (const scheme of ['light', 'dark']) {
  const ctx = await browser.newContext({
    viewport: { width: 360, height: 560 },
    colorScheme: scheme,
    serviceWorkers: 'block',
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; Pixel 6 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/450.0.0.0;]',
  });
  const page = await ctx.newPage();
  await visit(page, `/d/${open}`, h1(/Mwangaza/));
  await shot(page, `inapp-drive-${scheme}`);
  await visit(page, `/d/${open}/ledger`, h1('Public ledger'));
  await shot(page, `inapp-ledger-${scheme}`);
  await visit(page, `/d/${fresh}/pay`, h1('Pay by M-Pesa prompt'));
  await shot(page, `inapp-pay-${scheme}`);
  await ctx.close();
}
await browser.close();
console.log(`Saved ${count} screenshots in ${OUT}`);
