import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { runCron } from '../worker/cron';
import { AFTER_CLOSE_TTL_MS, PHONE_ENC_TTL_MS, PHONE_HASH_TTL_MS } from '../worker/services/retention';
import { closeDrive, fund, harness, makeDrive, paid, pay, pledge } from './helpers';

const row = <T>(sql: string, ...a: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...a)
    .first<T>();
const NOT_DEMO = { env: { DEMO_MODE: 'false' } };

describe('data retention', () => {
  it('clears the encrypted number as soon as a payment settles, and the number hash after a day', async () => {
    const h = harness(NOT_DEMO);
    const d = await makeDrive(h);
    const buyer = h.client();
    const id = (await pay(buyer, d.id, { scenario: undefined })).body.data.id as string;
    expect((await row<any>('SELECT phone_enc FROM contributions WHERE id = ?', id))!.phone_enc).toBeTruthy();
    h.advance(6000);
    await buyer.get(`/api/pub/contributions/${id}`);
    const settled = await row<any>('SELECT phone_enc, phone_hash FROM contributions WHERE id = ?', id);
    expect(settled.phone_enc).toBeNull();
    expect(settled.phone_hash).toBeTruthy();
    h.advance(PHONE_HASH_TTL_MS + 1000);
    await runCron(h.env, h.deps);
    const later = await row<any>('SELECT phone_hash, phone_masked FROM contributions WHERE id = ?', id);
    expect(later.phone_hash).toBeNull();
    expect(later.phone_masked).toBeTruthy(); // the treasurer still tells which payment is whose until the drive has been closed 30 days
  });

  it('clears an encrypted number that was never settled after two hours', async () => {
    const h = harness({ faults: true, ...NOT_DEMO });
    const d = await makeDrive(h);
    h.net.fault = 'network';
    const id = (await pay(h.client(), d.id, { scenario: undefined })).body.data.id as string;
    h.advance(PHONE_ENC_TTL_MS + 1000);
    await runCron(h.env, h.deps);
    expect((await row<any>('SELECT phone_enc FROM contributions WHERE id = ?', id))!.phone_enc).toBeNull();
  });

  it('erases every number copy on pledges and payments 30 days after the drive closes, and not before', async () => {
    const h = harness(NOT_DEMO);
    const d = await makeDrive(h);
    const p = await pledge(h.client(), d.id, { name: 'Kept Name', show_name: true });
    const payment = await paid(h, d.id, { amount: 200, scenario: undefined });
    await fund(d, 300);
    await closeDrive(d);
    h.advance(AFTER_CLOSE_TTL_MS - 86_400_000);
    await runCron(h.env, h.deps);
    expect(
      (await row<any>('SELECT phone_masked FROM pledges WHERE id = ?', p.body.data.id))!.phone_masked,
    ).toBeTruthy();
    h.advance(2 * 86_400_000);
    await runCron(h.env, h.deps);
    expect(await row('SELECT phone_hash, phone_masked FROM pledges WHERE id = ?', p.body.data.id)).toEqual({
      phone_hash: null,
      phone_masked: null,
    });
    expect(await row('SELECT phone_hash, phone_masked FROM contributions WHERE id = ?', payment)).toEqual({
      phone_hash: null,
      phone_masked: null,
    });
    expect((await row<any>('SELECT name FROM pledges WHERE id = ?', p.body.data.id))!.name).toBe('Kept Name'); // the name the pledger chose to show stays
    expect((await row<any>('SELECT COUNT(*) AS n FROM ledger_entries WHERE drive_id = ?', d.id))!.n).toBeGreaterThan(0);
  });

  it('lets a pledger on a closed drive erase their details without changing the final report', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const p = await pledge(h.client(), d.id, { amount: 900, name: 'Gone', show_name: true });
    await closeDrive(d);
    const before = (await h.client().get(`/api/pub/drives/${d.id}/ledger`)).body.data.report;
    expect((await h.client().post(`/api/pub/pledges/${p.body.data.id}/withdraw`)).body.data).toEqual({
      withdrawn: false,
      erased: true,
    });
    expect((await h.client().get(`/api/pub/drives/${d.id}/ledger`)).body.data.report).toEqual(before);
    expect(before).toMatchObject({ pledges_unfulfilled: 1, pledges_unfulfilled_amount: 900 });
    expect(await row('SELECT status, name, phone_hash FROM pledges WHERE id = ?', p.body.data.id)).toEqual({
      status: 'active',
      name: null,
      phone_hash: null,
    });
  });

  it('prunes old rate counters', async () => {
    const h = harness(NOT_DEMO);
    await env.DB.prepare('INSERT INTO rate_limits (bucket, at) VALUES (?, ?)')
      .bind('old', h.clock.now - 25 * 3_600_000)
      .run();
    await runCron(h.env, h.deps);
    expect((await row<any>(`SELECT COUNT(*) AS n FROM rate_limits WHERE bucket = 'old'`))!.n).toBe(0);
  });
});
