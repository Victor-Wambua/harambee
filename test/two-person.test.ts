import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { decideCash, decideSpend, fund, harness, key, ledgerOf, makeDrive, proposeSpend, recordCash } from './helpers';

/** The two-person rule through the API, including races. The database triggers are attacked in schema.test.ts. */
describe('cash needs a second member', () => {
  it('waits for approval, does not count until a different member approves, then counts once', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const r = await recordCash(await d.as('treasurer'), d, { amount: 1500 });
    expect(r.status).toBe(201);
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(0);
    expect((await decideCash(await d.as('chair'), d, r.body.data.id)).status).toBe(200);
    const l = await ledgerOf(h, d.id);
    expect(l.totals).toMatchObject({ raised: 1500, cash: 1500, balance: 1500 });
    expect(l.entries).toHaveLength(1);
  });

  it('refuses a cash entry approved by its own author', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const t = await d.as('treasurer');
    const r = await recordCash(t, d, { amount: 1500 });
    const own = await decideCash(t, d, r.body.data.id);
    expect(own.status).toBe(403);
    expect(own.body.error.message).toMatch(/recorded or proposed/);
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(0);
  });

  it('refuses the member who counted the cash, even though they did not record it', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const r = await recordCash(await d.as('treasurer'), d, { amount: 900, counted_by: d.members.secretary });
    const byCounter = await decideCash(await d.as('secretary'), d, r.body.data.id);
    expect(byCounter.status).toBe(403);
    expect(byCounter.body.error.message).toMatch(/counted/);
  });

  it('only the treasurer records cash, and a stranger cannot even see the drive', async () => {
    const h = harness();
    const d = await makeDrive(h);
    expect((await recordCash(await d.as('chair'), d)).status).toBe(403);
    const other = await makeDrive(h);
    const stranger = await other.as('treasurer');
    expect((await recordCash(stranger, d)).status).toBe(404);
    expect((await stranger.get(`/api/d/${d.id}/desk`)).status).toBe(404);
  });

  it('a rejected entry never counts and cannot be approved later', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const r = await recordCash(await d.as('treasurer'), d, { amount: 800 });
    expect((await decideCash(await d.as('chair'), d, r.body.data.id, 'reject')).status).toBe(200);
    expect((await decideCash(await d.as('signatory'), d, r.body.data.id, 'approve')).status).toBe(409);
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(0);
  });

  it('recording the same entry twice (double tap, same key) makes one entry', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const t = await d.as('treasurer');
    const k = key();
    const [a, b] = await Promise.all([
      recordCash(t, d, { client_key: k, amount: 700 }),
      recordCash(t, d, { client_key: k, amount: 700 }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.data.id).toBe(b.body.data.id);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM cash_entries WHERE drive_id = ?')
        .bind(d.id)
        .first<{ n: number }>())!.n,
    ).toBe(1);
    expect((await recordCash(t, d, { client_key: k, amount: 701 })).status).toBe(409);
  });
});

describe('races', () => {
  it('two members approving the same cash at once: exactly one decision, one ledger entry', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const r = await recordCash(await d.as('treasurer'), d, { amount: 2500 });
    const [x, y] = await Promise.all([
      decideCash(await d.as('chair'), d, r.body.data.id),
      decideCash(await d.as('signatory'), d, r.body.data.id),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    const l = await ledgerOf(h, d.id);
    expect(l.entries).toHaveLength(1);
    expect(l.totals.raised).toBe(2500);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM approvals WHERE subject_id = ?')
        .bind(r.body.data.id)
        .first<{ n: number }>())!.n,
    ).toBe(1);
  });

  it('an approval racing a rejection: one wins, and the ledger agrees with the winner', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const r = await recordCash(await d.as('treasurer'), d, { amount: 1000 });
    const [ap, rj] = await Promise.all([
      decideCash(await d.as('chair'), d, r.body.data.id, 'approve'),
      decideCash(await d.as('signatory'), d, r.body.data.id, 'reject'),
    ]);
    expect([ap.status, rj.status].sort()).toEqual([200, 409]);
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(ap.status === 200 ? 1000 : 0);
  });

  it('the same member approving twice (double tap) is one decision', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const r = await recordCash(await d.as('treasurer'), d, { amount: 600 });
    const c = await d.as('chair');
    const [x, y] = await Promise.all([decideCash(c, d, r.body.data.id), decideCash(c, d, r.body.data.id)]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(600);
  });

  it('two spends that together exceed the balance: the second approval is refused and stays waiting', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    const t = await d.as('treasurer');
    const a = await proposeSpend(t, d, { amount: 700, payee: 'Bursar A' });
    const b = await proposeSpend(t, d, { amount: 600, payee: 'Bursar B' });
    expect([a.status, b.status]).toEqual([201, 201]);
    const x = await decideSpend(await d.as('chair'), d, a.body.data.id);
    const y = await decideSpend(await d.as('chair'), d, b.body.data.id);
    expect([x.status, y.status]).toEqual([200, 422]);
    expect(y.body.error.code).toBe('exceeds_balance');
    expect((await ledgerOf(h, d.id)).totals).toMatchObject({ spent: 700, balance: 300 });
    // The refused one is still waiting, not lost: it can be rejected, or approved after more money arrives.
    const desk = (await (await d.as('chair')).get(`/api/d/${d.id}/desk`)).body.data;
    expect(desk.spends.find((s: any) => s.id === b.body.data.id).status).toBe('proposed');
    await fund(d, 400);
    expect((await decideSpend(await d.as('signatory'), d, b.body.data.id)).status).toBe(200);
    expect((await ledgerOf(h, d.id)).totals).toMatchObject({ spent: 1300, balance: 100 });
  });

  it('two spends approved at the same instant by two members: the pot never goes below zero', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    const t = await d.as('treasurer');
    const a = await proposeSpend(t, d, { amount: 700 });
    const b = await proposeSpend(t, d, { amount: 600 });
    const [x, y] = await Promise.all([
      decideSpend(await d.as('chair'), d, a.body.data.id),
      decideSpend(await d.as('signatory'), d, b.body.data.id),
    ]);
    expect([x.status, y.status].filter((s) => s === 200)).toHaveLength(1);
    const l = await ledgerOf(h, d.id);
    expect(l.totals.balance).toBeGreaterThanOrEqual(0);
    expect(l.totals.spent).toBeLessThanOrEqual(1000);
  });
});

describe('spending', () => {
  it('cannot be proposed for more than the balance, and shows the balance', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    const r = await proposeSpend(await d.as('treasurer'), d, { amount: 1001 });
    expect(r.status).toBe(422);
    expect(r.body.error).toMatchObject({ code: 'exceeds_balance', field: 'amount' });
    expect(r.body.error.message).toContain('KES 1,000');
  });

  it('cannot be approved by the treasurer who proposed it, or proposed by anyone but the treasurer', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    const t = await d.as('treasurer');
    const r = await proposeSpend(t, d, { amount: 200 });
    expect((await decideSpend(t, d, r.body.data.id)).status).toBe(403);
    expect((await proposeSpend(await d.as('chair'), d)).status).toBe(403);
  });

  it('needs a payee, a purpose, evidence and whole shillings', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    const t = await d.as('treasurer');
    for (const [over, field] of [
      [{ payee: '' }, 'payee'],
      [{ purpose: 'x' }, 'purpose'],
      [{ evidence_ref: '' }, 'evidence_ref'],
      [{ amount: 12.5 }, 'amount'],
      [{ amount: '1,000' }, 'amount'],
      [{ amount: 0 }, 'amount'],
    ] as const) {
      const r = await proposeSpend(t, d, over);
      expect(r.status, JSON.stringify(over)).toBe(422);
      expect(r.body.error.field).toBe(field);
    }
  });

  it('an approved spend shows in the ledger with its payee, purpose and evidence', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    const r = await proposeSpend(await d.as('treasurer'), d, { amount: 400 });
    await decideSpend(await d.as('signatory'), d, r.body.data.id);
    const spent = (await ledgerOf(h, d.id)).entries.find((e) => e.type === 'Spent');
    expect(spent).toMatchObject({ amount: 400, to: 'School bursar', balance_after: 600 });
    expect(spent.note).toContain('First term fees');
    expect(spent.note).toContain('Receipt 4471');
  });
});
