import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  SETTLE_MS,
  closeDrive,
  decideCash,
  decideSpend,
  fund,
  harness,
  ledgerOf,
  makeDrive,
  pay,
  pledge,
  poll,
  proposeSpend,
  recordCash,
} from './helpers';

describe('closing a drive', () => {
  it('needs a different member to approve, records the balance disposition and freezes the ledger', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 5000);
    const sp = await proposeSpend(await d.as('treasurer'), d, { amount: 3000 });
    await decideSpend(await d.as('chair'), d, sp.body.data.id);
    const chair = await d.as('chair');
    const prop = await chair.post(`/api/d/${d.id}/closure`, { disposition: 'returned' });
    expect(prop.status).toBe(201);
    expect((await ledgerOf(h, d.id)).drive).toMatchObject({ status: 'open' }); // one person cannot close a drive alone
    expect(
      (await chair.post(`/api/d/${d.id}/closure/${prop.body.data.id}/decision`, { decision: 'approve' })).status,
    ).toBe(403);
    expect(
      (
        await (
          await d.as('secretary')
        ).post(`/api/d/${d.id}/closure/${prop.body.data.id}/decision`, { decision: 'approve' })
      ).status,
    ).toBe(200);
    const l = await ledgerOf(h, d.id);
    expect(l.drive.status).toBe('closed');
    expect(l.totals).toMatchObject({ raised: 5000, spent: 3000, disposed: 2000, balance: 0 });
    expect(l.report).toMatchObject({ raised: 5000, spent: 3000, balance_disposed: 2000, disposition: 'returned' });
    expect(l.reconciles).toBe(true);
    expect(l.entries.at(-1)).toMatchObject({ type: 'Balance at closing', amount: 2000, balance_after: 0 });
  });

  it('only the chair proposes closing; carrying the balance needs a stated purpose', async () => {
    const h = harness();
    const d = await makeDrive(h);
    expect((await (await d.as('treasurer')).post(`/api/d/${d.id}/closure`, { disposition: 'returned' })).status).toBe(
      403,
    );
    const chair = await d.as('chair');
    expect((await chair.post(`/api/d/${d.id}/closure`, { disposition: 'carried' })).status).toBe(422);
    expect((await chair.post(`/api/d/${d.id}/closure`, { disposition: 'burn' })).status).toBe(422);
    expect(
      (await chair.post(`/api/d/${d.id}/closure`, { disposition: 'carried', carried_to: 'Bursary fund for next year' }))
        .status,
    ).toBe(201);
    expect((await chair.post(`/api/d/${d.id}/closure`, { disposition: 'returned' })).status).toBe(409); // one live closing at a time
  });

  it('a rejected closing can be proposed again', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const chair = await d.as('chair');
    const a = await chair.post(`/api/d/${d.id}/closure`, { disposition: 'returned' });
    expect(
      (
        await (
          await d.as('signatory')
        ).post(`/api/d/${d.id}/closure/${a.body.data.id}/decision`, { decision: 'reject' })
      ).status,
    ).toBe(200);
    expect((await chair.post(`/api/d/${d.id}/closure`, { disposition: 'returned' })).status).toBe(201);
  });

  it('waits until every cash entry and spend has been decided', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    const waiting = await recordCash(await d.as('treasurer'), d, { amount: 200 });
    const prop = await (await d.as('chair')).post(`/api/d/${d.id}/closure`, { disposition: 'returned' });
    const blocked = await (
      await d.as('signatory')
    ).post(`/api/d/${d.id}/closure/${prop.body.data.id}/decision`, { decision: 'approve' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('pending_items');
    expect((await ledgerOf(h, d.id)).drive.status).toBe('open');
    await decideCash(await d.as('chair'), d, waiting.body.data.id, 'reject');
    expect(
      (
        await (
          await d.as('signatory')
        ).post(`/api/d/${d.id}/closure/${prop.body.data.id}/decision`, { decision: 'approve' })
      ).status,
    ).toBe(200);
  });

  it('a closed drive refuses pledges, payments, cash and spending, with a plain message', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    await closeDrive(d);
    const buyer = h.client();
    const p = await pledge(buyer, d.id);
    expect(p.status).toBe(409);
    expect(p.body.error.code).toBe('drive_closed');
    const pay1 = await pay(buyer, d.id);
    expect(pay1.status).toBe(409);
    expect(pay1.body.error.message).toMatch(/closed/);
    expect((await recordCash(await d.as('treasurer'), d)).status).toBe(409);
    expect((await proposeSpend(await d.as('treasurer'), d)).status).toBe(409);
    expect((await ledgerOf(h, d.id)).entries).toHaveLength(2);
  });

  it('a closed drive with nothing in it closes with no disposition entry', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await closeDrive(d);
    const l = await ledgerOf(h, d.id);
    expect(l.entries).toEqual([]);
    expect(l.report).toMatchObject({ raised: 0, balance_disposed: 0 });
  });
});

describe('a payment that settles after the drive closed', () => {
  it('is stored as received but is not in the ledger, and is flagged for the committee', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    const buyer = h.client('198.51.100.30');
    const id = (await pay(buyer, d.id, { amount: 700 })).body.data.id as string;
    await closeDrive(d); // the prompt is out; the committee closes the drive before the contributor approves it
    h.advance(SETTLE_MS);
    const v = await poll(buyer, id);
    expect(v.stage).toBe('after_close');
    expect(v.receipt_id).toBeNull();
    const row = await env.DB.prepare('SELECT status, counted, flags FROM contributions WHERE id = ?')
      .bind(id)
      .first<any>();
    expect(row).toMatchObject({ status: 'succeeded', counted: 0 });
    expect(JSON.parse(row.flags)).toContain('after_close');
    const l = await ledgerOf(h, d.id);
    expect(l.totals.raised).toBe(1000);
    expect(l.entries.filter((e) => e.type === 'M-Pesa in')).toHaveLength(0);
    expect(l.report.received_after_close).toEqual({ count: 1, amount: 700 });
    expect(
      await env.DB.prepare('SELECT COUNT(*) AS n FROM receipts WHERE contribution_id = ?').bind(id).first(),
    ).toEqual({ n: 0 });
  });

  it('shows on the treasurer desk, where only the treasurer can acknowledge it (it is never ledgered)', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const buyer = h.client('198.51.100.31');
    const id = (await pay(buyer, d.id, { amount: 300 })).body.data.id as string;
    await closeDrive(d);
    h.advance(SETTLE_MS);
    await poll(buyer, id);
    const t = await d.as('treasurer');
    const desk = (await t.get(`/api/d/${d.id}/desk`)).body.data;
    expect(desk.attention).toHaveLength(1);
    expect(desk.attention[0]).toMatchObject({ id, kind: 'after_close', can_resolve: true });
    expect(
      (
        await (
          await d.as('chair')
        ).post(`/api/d/${d.id}/contributions/${id}/resolve`, { resolution: 'acknowledged', note: 'Seen' })
      ).status,
    ).toBe(403);
    expect(
      (await t.post(`/api/d/${d.id}/contributions/${id}/resolve`, { resolution: 'recorded', note: 'Seen it' })).status,
    ).toBe(422);
    expect(
      (
        await t.post(`/api/d/${d.id}/contributions/${id}/resolve`, {
          resolution: 'acknowledged',
          note: 'Will return it',
        })
      ).status,
    ).toBe(200);
    expect(
      (await t.post(`/api/d/${d.id}/contributions/${id}/resolve`, { resolution: 'acknowledged', note: 'Again' }))
        .status,
    ).toBe(409);
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(0);
  });

  it('a late success reported after the drive closed stays held for a person, and cannot be recorded into a closed ledger', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const buyer = h.client('198.51.100.32');
    const id = (await pay(buyer, d.id, { scenario: 'late_success' })).body.data.id as string;
    h.advance(95_000);
    await poll(buyer, id); // timed out
    await closeDrive(d);
    h.advance(20_000);
    expect((await poll(buyer, id)).stage).toBe('needs_review');
    const t = await d.as('treasurer');
    const rec = await t.post(`/api/d/${d.id}/contributions/${id}/resolve`, {
      resolution: 'recorded',
      note: 'On the statement',
    });
    expect(rec.status).toBe(409);
    expect(rec.body.error.code).toBe('drive_closed');
    expect(
      (
        await t.post(`/api/d/${d.id}/contributions/${id}/resolve`, {
          resolution: 'not_received',
          note: 'Not on the statement',
        })
      ).status,
    ).toBe(200);
  });
});

describe('a payment that needs review', () => {
  async function review() {
    const h = harness();
    const d = await makeDrive(h);
    const buyer = h.client('198.51.100.40');
    const id = (await pay(buyer, d.id, { scenario: 'callback_then_query_disagree', amount: 900 })).body.data
      .id as string;
    h.advance(SETTLE_MS);
    await poll(buyer, id);
    return { h, d, id };
  }

  it('is never applied automatically, and recording it needs a second member like cash', async () => {
    const { h, d, id } = await review();
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(0);
    const t = await d.as('treasurer');
    expect(
      (
        await t.post(`/api/d/${d.id}/contributions/${id}/resolve`, {
          resolution: 'recorded',
          note: 'On the till statement',
        })
      ).status,
    ).toBe(200);
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(0); // now a cash-style entry that waits for a different member
    const entry = (await t.get(`/api/d/${d.id}/desk`)).body.data.cash.find((c: any) => c.from_review);
    expect(entry).toMatchObject({ amount: 900, status: 'proposed', can_decide: false });
    expect((await decideCash(t, d, entry.id)).status).toBe(403);
    expect((await decideCash(await d.as('chair'), d, entry.id)).status).toBe(200);
    expect((await ledgerOf(h, d.id)).totals).toMatchObject({ raised: 900, cash: 900 });
  });

  it('can be marked not received, once, and only by the treasurer', async () => {
    const { d, id } = await review();
    expect(
      (
        await (
          await d.as('secretary')
        ).post(`/api/d/${d.id}/contributions/${id}/resolve`, { resolution: 'not_received', note: 'Nothing arrived' })
      ).status,
    ).toBe(403);
    const t = await d.as('treasurer');
    expect(
      (await t.post(`/api/d/${d.id}/contributions/${id}/resolve`, { resolution: 'not_received', note: 'x' })).status,
    ).toBe(422);
    expect(
      (
        await t.post(`/api/d/${d.id}/contributions/${id}/resolve`, {
          resolution: 'not_received',
          note: 'Nothing arrived',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await t.post(`/api/d/${d.id}/contributions/${id}/resolve`, {
          resolution: 'not_received',
          note: 'Nothing arrived',
        })
      ).status,
    ).toBe(409);
  });
});
