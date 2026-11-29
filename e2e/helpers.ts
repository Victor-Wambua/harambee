import { expect, type Page } from '@playwright/test';

export const BASE = 'http://localhost:8791';
export const PINS: Record<string, string> = {
  'Wanjiru Kariuki': '246810',
  'Otieno Odhiambo': '135792',
  'Achieng Akinyi': '864209',
  'Kamau Mwangi': '975318',
};
export const IDS: Record<string, string> = {
  'Wanjiru Kariuki': 'usr_wanjiru',
  'Otieno Odhiambo': 'usr_otieno',
  'Achieng Akinyi': 'usr_achieng',
  'Kamau Mwangi': 'usr_kamau',
};

/** Signs in through the form, the way a person does. The demo fills in the public PIN when a name is chosen. */
export async function signIn(page: Page, name: string): Promise<void> {
  await page.goto('/sign-in');
  await page.getByRole('radio', { name: new RegExp(name) }).check();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: 'Committee', exact: true })).toBeVisible();
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('link', { name: 'Committee sign in' }).first()).toBeVisible();
}

/** A tiny API client with a cookie jar, for setting up data that a test is not about. */
export class Api {
  cookies = new Map<string, string>();
  csrf = '';
  async call(method: string, path: string, body?: unknown) {
    const h: Record<string, string> = {};
    if (this.cookies.size) h.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf) h['X-CSRF-Token'] = this.csrf;
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const i = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, i), pair!.slice(i + 1));
    }
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  async login(name: string) {
    const r = await this.call('POST', '/api/auth/login', { user_id: IDS[name], pin: PINS[name] });
    if (r.status !== 200) throw new Error(`login ${name}: ${r.status} ${JSON.stringify(r.body)}`);
    this.csrf = r.body.data.csrf;
    return this;
  }
}

export const uuid = () => crypto.randomUUID();
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
export { inDays };

export async function sampleDrives(): Promise<{ open: string; closed: string }> {
  const r = (await (await fetch(`${BASE}/api/pub/drives`)).json()).data as { id: string; status: string }[];
  return { open: r.find((d) => d.status === 'open')!.id, closed: r.find((d) => d.status === 'closed')!.id };
}

export type Fresh = Awaited<ReturnType<typeof freshDrive>>;

/** A fresh drive with a known committee, made through the API. */
export async function freshDrive(title = 'Test bursary fund') {
  const chair = await new Api().login('Wanjiru Kariuki');
  const r = await chair.call('POST', '/api/drives', {
    client_key: uuid(),
    title,
    purpose: 'Fees for students. Invented for the tests.',
    occasion: 'school_fees',
    target: 50000,
    deadline: inDays(20),
    payoutKind: 'till',
    payoutLabel: 'Till 123456 (test)',
    committee: { chair: 'usr_wanjiru', treasurer: 'usr_otieno', secretary: 'usr_achieng', signatory: 'usr_kamau' },
  });
  if (r.status !== 201) throw new Error(`freshDrive: ${r.status} ${JSON.stringify(r.body)}`);
  return {
    id: r.body.data.id as string,
    chair,
    treasurer: await new Api().login('Otieno Odhiambo'),
    secretary: await new Api().login('Achieng Akinyi'),
    signatory: await new Api().login('Kamau Mwangi'),
  };
}

export async function memberId(d: Fresh, role: string): Promise<string> {
  const desk = await d.treasurer.call('GET', `/api/d/${d.id}/desk`);
  return desk.body.data.committee.find((m: { role: string }) => m.role === role).member_id;
}

export async function addCash(d: Fresh, amount: number, approve = true) {
  const r = await d.treasurer.call('POST', `/api/d/${d.id}/cash`, {
    client_key: uuid(),
    amount,
    given_by: 'Collection',
    counted_by: await memberId(d, 'secretary'),
  });
  if (approve)
    await d.signatory.call('POST', `/api/d/${d.id}/cash/${r.body.data.id}/decision`, { decision: 'approve' });
  return r.body.data.id as string;
}

/** A contributor pledges and pays through the public API, and waits until the stub gateway has settled the payment. */
export async function pledgeAndPay(driveId: string) {
  const pub = new Api();
  const plg = await pub.call('POST', `/api/pub/drives/${driveId}/pledges`, {
    client_key: uuid(),
    amount: 2000,
    promise_date: inDays(5),
    phone: '0712000111',
    show_name: false,
  });
  const pledgeId = plg.body.data.id as string;
  const pay = await pub.call('POST', `/api/pub/drives/${driveId}/pay`, {
    checkout_key: uuid(),
    phone: '0712000111',
    amount: 1000,
    pledge_id: pledgeId,
  });
  const contributionId = pay.body.data.id as string;
  for (let i = 0; i < 40; i++) {
    const v = await pub.call('GET', `/api/pub/contributions/${contributionId}`);
    if (v.body.data.stage === 'paid') return { pledgeId, contributionId, receiptId: v.body.data.receipt_id as string };
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('payment did not settle');
}

/** True when any figure on the page is split across two lines (for example "2,80" over "0"). */
export async function brokenFigures(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = [];
    const sel = '.money, .amt, td.num, .tally dd, .nowrap, .countdown';
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (!el.offsetParent) continue;
      const range = document.createRange();
      range.selectNodeContents(el);
      // Count lines by vertical overlap, so a smaller "KES" next to a large figure is still one line.
      const rects = [...range.getClientRects()].filter((r) => r.width > 0).sort((x, y) => x.top - y.top);
      let lines = 0;
      let bottom = -Infinity;
      for (const r of rects) {
        if (r.top >= bottom - 1) lines++;
        bottom = Math.max(bottom, r.bottom);
      }
      if (lines > 1 && /\d/.test(el.textContent ?? '')) bad.push(el.textContent!.trim());
    }
    return bad;
  });
}
