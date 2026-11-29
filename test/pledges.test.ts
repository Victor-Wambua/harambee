import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { decideCash, harness, key, ledgerOf, makeDrive, newPhone, paid, pledge, recordCash } from './helpers';

const publicDrive = async (h: ReturnType<typeof harness>, id: string) =>
  (await h.client().get(`/api/pub/drives/${id}`)).body.data;

describe('pledges', () => {
  it('are promises: shown separately from money received, and never in the ledger', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const r = await pledge(h.client(), d.id, { amount: 2000 });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ amount: 2000, paid: 0, fulfilled: 0, remaining: 2000, state: 'unpaid' });
    expect(await publicDrive(h, d.id)).toMatchObject({ raised: 0, pledged: 2000, outstanding: 2000, pledge_count: 1 });
    expect((await ledgerOf(h, d.id)).entries).toEqual([]);
  });

  it('one tap twice makes one pledge; the same key with other details is refused', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const body = { client_key: key(), amount: 1000, promise_date: '2026-12-05', phone: newPhone(), show_name: false };
    const [a, b] = await Promise.all([
      h.client().post(`/api/pub/drives/${d.id}/pledges`, body),
      h.client().post(`/api/pub/drives/${d.id}/pledges`, body),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.data.id).toBe(b.body.data.id);
    expect((await h.client().post(`/api/pub/drives/${d.id}/pledges`, { ...body, amount: 1001 })).status).toBe(409);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM pledges WHERE drive_id = ?').bind(d.id).first<{ n: number }>())!
        .n,
    ).toBe(1);
  });

  it('validates what people type, field by field', async () => {
    const h = harness();
    const d = await makeDrive(h);
    for (const [over, field] of [
      [{ amount: 0 }, 'amount'],
      [{ amount: 1.5 }, 'amount'],
      [{ amount: 2_000_000 }, 'amount'],
      [{ promise_date: '2026-11-01' }, 'promise_date'],
      [{ promise_date: '2027-03-01' }, 'promise_date'],
      [{ promise_date: 'soon' }, 'promise_date'],
      [{ phone: '123' }, 'phone'],
      [{ show_name: true }, 'name'],
    ] as const) {
      const r = await pledge(h.client(), d.id, over);
      expect(r.status, JSON.stringify(over)).toBe(422);
      expect(r.body.error.field).toBe(field);
    }
  });

  it('are anonymous by default, and the name shows only when the pledger chose it', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await pledge(h.client(), d.id, { amount: 500, name: 'Wambui' });
    await pledge(h.client(), d.id, { amount: 700, name: 'Otis', show_name: true });
    await paid(h, d.id, { amount: 500, name: 'Hidden Name' });
    await paid(h, d.id, { amount: 600, name: 'Shown Name', show_name: true });
    await paid(h, d.id, { amount: 100 });
    const pub = await publicDrive(h, d.id);
    expect(pub.recent.map((r: any) => r.who).sort()).toEqual(['Anonymous', 'Anonymous', 'Shown Name']);
    for (const hidden of ['Hidden Name', 'Wambui', 'Otis']) expect(JSON.stringify(pub)).not.toContain(hidden);
  });

  it('are fulfilled by payments: partly, fully, and a second payment is a gift', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const pid = (await pledge(h.client(), d.id, { amount: 2000 })).body.data.id as string;
    await paid(h, d.id, { amount: 1000, pledge_id: pid });
    expect((await h.client().get(`/api/pub/pledges/${pid}`)).body.data).toMatchObject({
      paid: 1000,
      fulfilled: 1000,
      remaining: 1000,
      state: 'partly',
    });
    await paid(h, d.id, { amount: 1000, pledge_id: pid });
    expect((await h.client().get(`/api/pub/pledges/${pid}`)).body.data).toMatchObject({
      fulfilled: 2000,
      remaining: 0,
      state: 'fulfilled',
      gift: 0,
    });
    // Paid twice: both are real money. The pledge stays at its amount; the excess is a gift.
    await paid(h, d.id, { amount: 1000, pledge_id: pid });
    expect((await h.client().get(`/api/pub/pledges/${pid}`)).body.data).toMatchObject({
      paid: 3000,
      fulfilled: 2000,
      gift: 1000,
      remaining: 0,
      state: 'fulfilled',
    });
    expect((await ledgerOf(h, d.id)).totals).toMatchObject({ raised: 3000, pledged: 2000, pledges_outstanding: 0 });
  });

  it('approved cash against a pledge fulfils it too, but only once approved', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const pid = (await pledge(h.client(), d.id, { amount: 3000 })).body.data.id as string;
    const c = await recordCash(await d.as('treasurer'), d, { amount: 3000, pledge_id: pid });
    expect((await h.client().get(`/api/pub/pledges/${pid}`)).body.data.fulfilled).toBe(0);
    await decideCash(await d.as('chair'), d, c.body.data.id);
    expect((await h.client().get(`/api/pub/pledges/${pid}`)).body.data).toMatchObject({
      fulfilled: 3000,
      state: 'fulfilled',
    });
  });

  it('refuse a payment against a pledge from another drive', async () => {
    const h = harness();
    const a = await makeDrive(h);
    const b = await makeDrive(h);
    const pid = (await pledge(h.client(), a.id)).body.data.id as string;
    const r = await h
      .client()
      .post(`/api/pub/drives/${b.id}/pay`, {
        checkout_key: key(),
        phone: newPhone(),
        amount: 100,
        pledge_id: pid,
        scenario: 'success',
      });
    expect(r.status).toBe(422);
    expect(r.body.error.field).toBe('pledge_id');
  });

  it('can be withdrawn, which erases the number and name and leaves no outstanding promise', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const pid = (await pledge(h.client(), d.id, { amount: 800, name: 'Someone', show_name: true })).body.data
      .id as string;
    expect((await h.client().post(`/api/pub/pledges/${pid}/withdraw`)).body.data).toEqual({
      withdrawn: true,
      erased: true,
    });
    expect(
      await env.DB.prepare('SELECT status, name, phone_hash, phone_masked FROM pledges WHERE id = ?').bind(pid).first(),
    ).toEqual({ status: 'withdrawn', name: null, phone_hash: null, phone_masked: null });
    expect(await publicDrive(h, d.id)).toMatchObject({ pledged: 0, outstanding: 0, pledge_count: 0 });
    expect(
      (
        await h
          .client()
          .post(`/api/pub/drives/${d.id}/pay`, {
            checkout_key: key(),
            phone: newPhone(),
            amount: 100,
            pledge_id: pid,
            scenario: 'success',
          })
      ).status,
    ).toBe(422);
  });

  it('refuse a pledge id that was not issued here or belongs to nobody', async () => {
    const h = harness();
    expect((await h.client().get('/api/pub/pledges/aaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
    expect((await h.client().post('/api/pub/pledges/x/withdraw')).status).toBe(404);
  });

  it('stop being taken after the deadline, while payments still are', async () => {
    const h = harness({ start: Date.parse('2026-12-21T09:00:00Z') });
    const d = await makeDrive(h, { deadline: '2026-12-22' });
    h.advance(3 * 86_400_000);
    const p = await pledge(h.client(), d.id, { promise_date: '2026-12-22' });
    expect(p.status).toBe(409);
    expect(p.body.error.code).toBe('deadline_passed');
    expect((await publicDrive(h, d.id)).accepts).toMatchObject({
      pledges: false,
      payments: true,
      reason: 'deadline_passed',
    });
    expect(
      (
        await h
          .client()
          .post(`/api/pub/drives/${d.id}/pay`, {
            checkout_key: key(),
            phone: newPhone(),
            amount: 100,
            scenario: 'success',
          })
      ).status,
    ).toBe(201);
  });
});
