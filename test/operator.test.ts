import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { runCron } from '../worker/cron';
import { HOLD_THRESHOLD } from '../worker/domain/report-hold';
import { decideCash, harness, ledgerOf, makeDrive, pay, pledge, recordCash } from './helpers';

const OP = { 'X-Operator-Token': 'test-operator-token-0123456789' };
const one = async (sql: string, ...a: unknown[]) =>
  (await env.DB.prepare(sql)
    .bind(...a)
    .first<{ n: number }>())!.n;

describe('reporting a fake drive', () => {
  it('needs several different people before the drive is paused, and a repeat from one address counts once', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const report = (ip: string) =>
      h.client(ip).post(`/api/pub/drives/${d.id}/report`, { reason: 'fake', note: 'Looks wrong' });
    for (let i = 0; i < HOLD_THRESHOLD - 1; i++) expect((await report(`192.0.2.${i + 1}`)).body.data.held).toBe(false);
    expect((await report('192.0.2.1')).body.data.held).toBe(false); // the same address again
    expect((await report('192.0.2.50')).body.data.held).toBe(true);
    const pub = (await h.client().get(`/api/pub/drives/${d.id}`)).body.data;
    expect(pub.held).toBe(true);
    expect(pub.accepts).toMatchObject({ pledges: false, payments: false, reason: 'held' });
  });

  it('refuses a reason that is not on the list, and limits reports per address', async () => {
    const h = harness();
    const d = await makeDrive(h);
    expect((await h.client().post(`/api/pub/drives/${d.id}/report`, { reason: 'because' })).status).toBe(422);
    const c = h.client('192.0.2.200');
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await c.post(`/api/pub/drives/${d.id}/report`, { reason: 'other' })).status;
    expect(last).toBe(429);
  });

  it('a held drive takes no new pledges or payments, but its page, ledger and committee desk stay readable', async () => {
    const h = harness();
    const d = await makeDrive(h);
    for (let i = 0; i < HOLD_THRESHOLD; i++)
      await h.client(`192.0.2.${i + 1}`).post(`/api/pub/drives/${d.id}/report`, { reason: 'fake' });
    const p = await pledge(h.client(), d.id);
    expect(p.status).toBe(409);
    expect(p.body.error.code).toBe('drive_held');
    expect((await pay(h.client(), d.id)).body.error.code).toBe('drive_held');
    expect((await h.client().get(`/api/pub/drives/${d.id}/ledger`)).status).toBe(200);
    expect((await (await d.as('chair')).get(`/api/d/${d.id}/desk`)).body.data.drive.held).toBe(true);
    const r = await recordCash(await d.as('treasurer'), d);
    expect((await decideCash(await d.as('chair'), d, r.body.data.id)).status).toBe(200); // what was already happening can finish
  });

  it('stores an address hash, never the address', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await h.client('203.0.113.77').post(`/api/pub/drives/${d.id}/report`, { reason: 'fake' });
    const row = await env.DB.prepare('SELECT reporter_hash FROM reports WHERE drive_id = ?')
      .bind(d.id)
      .first<{ reporter_hash: string }>();
    expect(row!.reporter_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(row)).not.toContain('203.0.113.77');
  });
});

describe('the operator', () => {
  it('does not exist without the token secret, and refuses a wrong or missing token', async () => {
    expect(
      (
        await harness({ env: { OPERATOR_TOKEN: undefined } })
          .client()
          .post('/api/operator/reset', {}, OP)
      ).status,
    ).toBe(404);
    const h = harness();
    expect((await h.client().post('/api/operator/reset', {})).status).toBe(401);
    expect(
      (await h.client().post('/api/operator/reset', {}, { 'X-Operator-Token': 'wrong-token-wrong-token' })).status,
    ).toBe(401);
    const d = await makeDrive(h);
    expect((await (await d.as('chair')).post('/api/operator/reset', {})).status).toBe(401); // a committee member's session is not an operator
  });

  it('limits wrong tokens per address', async () => {
    const c = harness().client('192.0.2.222');
    let last = 0;
    for (let i = 0; i < 11; i++)
      last = (await c.post('/api/operator/reset', {}, { 'X-Operator-Token': `wrong-token-${i}-xxxxxxxx` })).status;
    expect(last).toBe(429);
    expect((await c.post('/api/operator/reset', {}, OP)).status).toBe(429);
  });

  it('lists held drives and lifts a hold, which reviews the reports', async () => {
    const h = harness();
    const d = await makeDrive(h);
    for (let i = 0; i < HOLD_THRESHOLD; i++)
      await h.client(`192.0.2.${i + 1}`).post(`/api/pub/drives/${d.id}/report`, { reason: 'fake' });
    expect((await h.client().get('/api/operator/reports', OP)).body.data.find((x: any) => x.id === d.id)).toMatchObject(
      { held: true, open_reports: HOLD_THRESHOLD },
    );
    expect((await h.client().post(`/api/operator/drives/${d.id}/hold`, { held: 'no' }, OP)).status).toBe(422);
    expect((await h.client().post(`/api/operator/drives/${d.id}/hold`, { held: false }, OP)).body.data.held).toBe(
      false,
    );
    expect((await pledge(h.client(), d.id)).status).toBe(201);
    expect(
      (await h.client('192.0.2.99').post(`/api/pub/drives/${d.id}/report`, { reason: 'fake' })).body.data.held,
    ).toBe(false); // reviewed reports no longer count
    expect((await h.client().post('/api/operator/drives/aaaaaaaaaaaaaaaaaaaa/hold', { held: true }, OP)).status).toBe(
      404,
    );
  });
});

describe('the demo reset', () => {
  it('puts the demo back to its sample drives, which obey every rule, and keeps the audit log', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await recordCash(await d.as('treasurer'), d);
    const auditBefore = await one('SELECT COUNT(*) AS n FROM audit_log');
    const r = await h.client().post('/api/operator/reset', {}, OP);
    expect(r.status).toBe(200);
    expect(r.body.data.drives).toBe(2);
    expect(await one('SELECT COUNT(*) AS n FROM drives')).toBe(2);
    expect(await one('SELECT COUNT(*) AS n FROM drives WHERE id = ?', d.id)).toBe(0);
    expect(await one('SELECT COUNT(*) AS n FROM audit_log')).toBeGreaterThan(auditBefore);
    expect(await one(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'demo_reset'`)).toBeGreaterThanOrEqual(1);
    const list = (await h.client().get('/api/pub/drives')).body.data;
    const open = list.find((x: any) => x.status === 'open');
    const closed = list.find((x: any) => x.status === 'closed');
    expect(open.title).toBe('Mwangaza Secondary bursary fund');
    expect(closed.title).toBe('Kiambu youth football kit');
    const ledger = await ledgerOf(h, open.id);
    expect(ledger.reconciles).toBe(true);
    expect(ledger.totals).toMatchObject({ raised: 26000, spent: 20000, balance: 6000 });
    const closedLedger = await ledgerOf(h, closed.id);
    expect(closedLedger.totals).toMatchObject({ raised: 40000, spent: 36500, disposed: 3500, balance: 0 });
    expect(closedLedger.report).toMatchObject({ disposition: 'returned' });
    // The seeded ledger's order and its dates agree.
    const ats = ledger.entries.map((e: any) => e.at);
    expect([...ats].sort()).toEqual(ats);
  });

  it('the seeded history has a different member approving every cash entry and spend', async () => {
    const h = harness();
    await h.client().post('/api/operator/reset', {}, OP);
    expect(
      await one(
        `SELECT COUNT(*) AS n FROM approvals a
         LEFT JOIN cash_entries c ON a.subject_type = 'cash' AND c.id = a.subject_id
         LEFT JOIN disbursements s ON a.subject_type = 'disbursement' AND s.id = a.subject_id
         WHERE a.approver_member_id IN (COALESCE(c.recorded_by, ''), COALESCE(c.counted_by, ''), COALESCE(s.proposed_by, ''))`,
      ),
    ).toBe(0);
  });

  it('is available only in demo mode, and leaves a real deployment untouched', async () => {
    const h = harness({ env: { DEMO_MODE: 'false' } });
    const d = await makeDrive(h);
    expect((await h.client().post('/api/operator/reset', {}, OP)).status).toBe(404);
    expect(await one('SELECT COUNT(*) AS n FROM drives WHERE id = ?', d.id)).toBe(1);
  });

  it('deletes in one transaction: a failure part-way deletes nothing and leaves the flag down', async () => {
    const h = harness();
    await h.client().post('/api/operator/reset', {}, OP);
    const before = await one('SELECT COUNT(*) AS n FROM ledger_entries');
    const drives = await one('SELECT COUNT(*) AS n FROM drives');
    // The same shape as the reset batch, with a statement that must fail (a NOT NULL violation) at the end.
    await expect(
      env.DB.batch([
        env.DB.prepare('UPDATE demo_state SET resetting = 1 WHERE id = 1'),
        env.DB.prepare('DELETE FROM ledger_entries'),
        env.DB.prepare('DELETE FROM approvals'),
        env.DB.prepare('INSERT INTO users (id, name, created_at) VALUES (NULL, NULL, 0)'),
      ]),
    ).rejects.toThrow();
    expect(
      (await env.DB.prepare('SELECT resetting FROM demo_state WHERE id = 1').first<{ resetting: number }>())!.resetting,
    ).toBe(0);
    expect(await one('SELECT COUNT(*) AS n FROM ledger_entries')).toBe(before);
    expect(await one('SELECT COUNT(*) AS n FROM drives')).toBe(drives);
    await expect(env.DB.prepare('DELETE FROM ledger_entries').run()).rejects.toThrow(/append-only/); // outside the reset batch, still append-only
  });

  it('a demo emptied by a reset whose seeding failed is seeded again on the next cron run', async () => {
    const h = harness();
    await env.DB.prepare(`UPDATE users SET active = 0 WHERE id = 'usr_wanjiru'`).run();
    try {
      expect((await h.client().post('/api/operator/reset', {}, OP)).status).toBe(422); // the seed cannot find an active chair, so it stops after the deletes
      expect(await one('SELECT COUNT(*) AS n FROM drives')).toBe(0);
    } finally {
      await env.DB.prepare(`UPDATE users SET active = 1 WHERE id = 'usr_wanjiru'`).run();
    }
    await runCron(h.env, h.deps);
    expect(await one('SELECT COUNT(*) AS n FROM drives')).toBe(2);
  });

  it('nightly: seeds a fresh deployment on its first run, resets once per Nairobi day, never twice, never on first sight of data', async () => {
    const h = harness();
    await env.DB.prepare('UPDATE demo_state SET last_reset_day = NULL').run();
    const d = await makeDrive(h);
    await runCron(h.env, h.deps); // a deployment that already has data records today and deletes nothing
    expect(await one('SELECT COUNT(*) AS n FROM drives WHERE id = ?', d.id)).toBe(1);
    expect((await env.DB.prepare('SELECT last_reset_day AS d FROM demo_state').first<{ d: string }>())!.d).toBe(
      '2026-11-28',
    );
    h.advance(3 * 3_600_000); // the same Nairobi day later: nothing happens
    await runCron(h.env, h.deps);
    expect(await one('SELECT COUNT(*) AS n FROM drives WHERE id = ?', d.id)).toBe(1);
    h.advance(10 * 3_600_000); // past Nairobi midnight (21:00 UTC): reset, once
    await runCron(h.env, h.deps);
    expect(await one('SELECT COUNT(*) AS n FROM drives WHERE id = ?', d.id)).toBe(0);
    const nightly = () =>
      one(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'demo_reset' AND detail LIKE '%nightly%'`);
    const n = await nightly();
    h.advance(60_000);
    await runCron(h.env, h.deps);
    expect(await nightly()).toBe(n);
    // An empty deployment is seeded on its first run without waiting for midnight.
    await env.DB.batch([
      env.DB.prepare('UPDATE demo_state SET resetting = 1'),
      ...[
        'ledger_entries',
        'approvals',
        'receipts',
        'cash_entries',
        'disbursements',
        'closures',
        'contributions',
        'pledges',
        'reports',
        'committee_members',
        'drives',
      ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
      env.DB.prepare('UPDATE demo_state SET resetting = 0, last_reset_day = NULL'),
    ]);
    await runCron(h.env, h.deps);
    expect(await one('SELECT COUNT(*) AS n FROM drives')).toBe(2);
  });

  it('does nothing outside demo mode', async () => {
    const h = harness({ env: { DEMO_MODE: 'false' } });
    await env.DB.prepare(`UPDATE demo_state SET last_reset_day = '2020-01-01'`).run();
    const d = await makeDrive(h);
    await runCron(h.env, h.deps);
    expect(await one('SELECT COUNT(*) AS n FROM drives WHERE id = ?', d.id)).toBe(1);
  });
});
