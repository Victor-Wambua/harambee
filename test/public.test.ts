import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  SETTLE_MS,
  decideSpend,
  fund,
  harness,
  key,
  ledgerOf,
  makeDrive,
  newPhone,
  paid,
  pay,
  pledge,
  poll,
  proposeSpend,
} from './helpers';

/** Phone digits, full or partial, must never leave the server in anything a public page or an export shows. */
describe('what the public sees', () => {
  it('shows the drive page with committee names, progress and an unverified-organiser flag, and no contributor data', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await pledge(h.client(), d.id, { phone: '0711222333', name: 'Private Person', amount: 900 });
    await paid(h, d.id, { phone: '0733444555', name: 'Giver Name', amount: 400 });
    const r = await h.client().get(`/api/pub/drives/${d.id}`);
    const text = JSON.stringify(r.body);
    expect(r.body.data).toMatchObject({ title: 'Bursary fund', verified_organiser: false, raised: 400, pledged: 900 });
    expect(r.body.data.committee.map((c: any) => c.role)).toEqual(['chair', 'treasurer', 'secretary', 'signatory']);
    for (const secret of ['0711222333', '711222333', '0733444555', '733444555', 'Private Person', 'Giver Name', '07**'])
      expect(text, secret).not.toContain(secret);
    expect(text).not.toMatch(/phone_|pin_|hash/);
  });

  it('shows the payout destination as text', async () => {
    const h = harness();
    const d = await makeDrive(h);
    expect((await h.client().get(`/api/pub/drives/${d.id}`)).body.data.payout).toEqual({
      kind: 'till',
      label: 'Till 123456 (test)',
    });
  });

  it('lists drives on the demo home page, and none outside demo mode', async () => {
    const h = harness();
    const d = await makeDrive(h);
    expect((await h.client().get('/api/pub/drives')).body.data.map((x: any) => x.id)).toContain(d.id);
    const off = harness({ env: { DEMO_MODE: 'false' } });
    const e = await makeDrive(off);
    expect((await off.client().get('/api/pub/drives')).body.data.map((x: any) => x.id)).not.toContain(e.id);
    expect((await off.client().get(`/api/pub/drives/${e.id}`)).status).toBe(200); // reachable by its link
  });

  it('keeps the ledger free of phone digits, plain contributors anonymous, and names only where chosen', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await paid(h, d.id, { phone: '0711999888', amount: 300 });
    await paid(h, d.id, { phone: '0722111000', amount: 200, name: 'Named Giver', show_name: true });
    await fund(d, 1000);
    const sp = await proposeSpend(await d.as('treasurer'), d, { amount: 100 });
    await decideSpend(await d.as('signatory'), d, sp.body.data.id);
    const l = await ledgerOf(h, d.id);
    const text = JSON.stringify(l);
    for (const secret of ['0711999888', '711999888', '0722111000', '722111000'])
      expect(text, secret).not.toContain(secret);
    const from = l.entries.map((e) => e.from);
    expect(from.some((f) => /^Anonymous \(C-[0-9A-F]{5}\)$/.test(f))).toBe(true);
    expect(from.some((f) => f.startsWith('Named Giver (C-'))).toBe(true);
    expect(l.reconciles).toBe(true);
    expect(l.totals).toMatchObject({ raised: 1500, spent: 100, balance: 1400 });
  });

  it('gives the same contributor the same short code on every row, and a different one on another drive', async () => {
    const h = harness();
    const a = await makeDrive(h);
    const b = await makeDrive(h);
    const phone = newPhone();
    await paid(h, a.id, { phone, amount: 100 });
    await paid(h, a.id, { phone, amount: 150 });
    const codes = (
      await env.DB.prepare('SELECT contributor_code AS c FROM contributions WHERE drive_id = ?')
        .bind(a.id)
        .all<{ c: string }>()
    ).results.map((x) => x.c);
    expect(new Set(codes).size).toBe(1);
    await paid(h, b.id, { phone, amount: 100 });
    expect(
      (await env.DB.prepare('SELECT contributor_code AS c FROM contributions WHERE drive_id = ?')
        .bind(b.id)
        .first<{ c: string }>())!.c,
    ).not.toBe(codes[0]);
  });
});

/** A small RFC 4180 reader, so the test checks what a spreadsheet would read, not what a regex guesses. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') continue;
    else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  return rows;
}

describe('the CSV export', () => {
  it('has masked identifiers only, negative money out, and neutralises formulas in names and payees', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await paid(h, d.id, { phone: '0711999888', amount: 500, name: '=HYPERLINK("http://evil")', show_name: true });
    await fund(d, 500);
    const sp = await proposeSpend(await d.as('treasurer'), d, { amount: 200, payee: '@SUM(A1)', purpose: '+cmd|calc' });
    await decideSpend(await d.as('signatory'), d, sp.body.data.id);
    const res = await h.client().raw('GET', `/api/pub/drives/${d.id}/ledger.csv`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toMatch(/text\/csv/);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Content-Disposition')).toMatch(/attachment/);
    const csv = await res.text();
    const rows = parseCsv(csv);
    expect(rows[0]!.join(',')).toBe('n,date_nairobi,type,amount_kes,balance_after_kes,from,to,note');
    expect(rows).toHaveLength(4);
    expect(rows.at(-1)![3]).toBe('-200');
    expect(csv).not.toMatch(/711999888/);
    // No text cell, as a spreadsheet reads it, starts with a formula character (the amount columns are numbers).
    for (const row of rows.slice(1)) for (const i of [0, 1, 2, 5, 6, 7]) expect(row[i]).not.toMatch(/^[=+\-@\t]/);
    expect(rows.flat().some((c) => c.startsWith(`'=HYPERLINK`))).toBe(true);
    expect(rows.flat().some((c) => c === "'@SUM(A1)")).toBe(true);
    expect(rows.slice(1).reduce((a, r) => a + Number(r[3]), 0)).toBe(800); // money in minus money out is the final balance
    expect(rows.at(-1)![4]).toBe('800');
  });

  it('refuses a drive that does not exist', async () => {
    expect((await harness().client().get('/api/pub/drives/aaaaaaaaaaaaaaaaaaaa/ledger.csv')).status).toBe(404);
  });
});

describe('receipts and verification', () => {
  it('gives a receipt only for a succeeded payment, and the code verifies only for that', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const buyer = h.client();
    const failed = (await pay(buyer, d.id, { scenario: 'wrong_pin' })).body.data.id;
    const ok = (await pay(buyer, d.id, { amount: 750 })).body.data.id;
    h.advance(SETTLE_MS);
    expect((await poll(buyer, failed)).receipt_id).toBeNull();
    const v = await poll(buyer, ok);
    expect(v.stage).toBe('paid');
    const rec = (await buyer.get(`/api/pub/receipts/${v.receipt_id}`)).body.data;
    expect(rec).toMatchObject({ amount: 750, drive_title: 'Bursary fund' });
    expect(rec.mpesa_receipt).toMatch(/^MOCK/);
    expect(rec.code).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
    const good = await buyer.get(`/api/pub/verify/${rec.code.toLowerCase().replace('-', ' ')}`);
    expect(good.status).toBe(200);
    expect(good.body.data).toMatchObject({ genuine: true, amount: 750, drive_title: 'Bursary fund' });
    expect(JSON.stringify(good.body)).not.toMatch(/phone|07\*\*/);
    expect((await buyer.get('/api/pub/verify/ABCDE-FGHJK')).status).toBe(404);
    expect((await buyer.get('/api/pub/receipts/aaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
  });

  it('refuses a receipt whose stored fields were altered (the proof no longer matches)', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const id = await paid(h, d.id, { amount: 400 });
    const rec = (await env.DB.prepare('SELECT * FROM receipts WHERE contribution_id = ?').bind(id).first<any>())!;
    // Receipts are immutable by trigger, so tamper the way an attacker with the database could: replace the row under the reset flag.
    await env.DB.batch([
      env.DB.prepare('UPDATE demo_state SET resetting = 1 WHERE id = 1'),
      env.DB.prepare('DELETE FROM receipts WHERE id = ?').bind(rec.id),
      env.DB.prepare(
        `INSERT INTO receipts (id, contribution_id, drive_id, code, drive_title, amount, mpesa_receipt, paid_at, proof) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        rec.id,
        rec.contribution_id,
        rec.drive_id,
        rec.code,
        rec.drive_title,
        rec.amount,
        rec.mpesa_receipt,
        rec.paid_at + 1,
        rec.proof,
      ),
      env.DB.prepare('UPDATE demo_state SET resetting = 0 WHERE id = 1'),
    ]);
    expect((await h.client().get(`/api/pub/receipts/${rec.id}`)).status).toBe(404);
  });

  it('limits code lookups per address, found or not', async () => {
    const c = harness().client('192.0.2.150');
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await c.get('/api/pub/verify/ABCDE-FGHJK')).status;
    expect(last).toBe(429);
  });

  it('lets a contributor erase their number and name from a payment, and says whether anything was erased', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const buyer = h.client();
    const r = await pay(buyer, d.id, { name: 'Erase Me', show_name: true });
    h.advance(SETTLE_MS);
    const v = await poll(buyer, r.body.data.id);
    expect((await buyer.post(`/api/pub/receipts/${v.receipt_id}/forget`)).body.data.forgotten).toBe(true);
    expect(
      await env.DB.prepare(
        'SELECT name, show_name, phone_hash, phone_masked, phone_enc FROM contributions WHERE id = ?',
      )
        .bind(r.body.data.id)
        .first(),
    ).toEqual({ name: null, show_name: 0, phone_hash: null, phone_masked: null, phone_enc: null });
    expect((await buyer.post(`/api/pub/receipts/${v.receipt_id}/forget`)).body.data.forgotten).toBe(false);
    expect(JSON.stringify((await h.client().get(`/api/pub/drives/${d.id}`)).body)).not.toContain('Erase Me');
    void key;
  });
});
