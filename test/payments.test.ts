import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { runCron } from '../worker/cron';
import { SETTLE_MS, harness, key, ledgerOf, makeDrive, newPhone, pay, poll } from './helpers';

async function setup(opts: Parameters<typeof harness>[0] = {}) {
  const h = harness(opts);
  const d = await makeDrive(h);
  return { h, d, buyer: h.client('198.51.100.7') };
}

const count = async (sql: string, ...args: unknown[]) =>
  (await env.DB.prepare(sql)
    .bind(...args)
    .first<{ n: number }>())!.n;

describe('a contributor pays by prompt', () => {
  it('goes from waiting to confirming to paid, and only then is it in the ledger with a receipt', async () => {
    const { h, d, buyer } = await setup();
    const r = await pay(buyer, d.id, { amount: 1500 });
    expect(r.status).toBe(201);
    const id = r.body.data.id as string;
    expect(r.body.data).toMatchObject({ stage: 'pending', receipt_id: null, amount: 1500 });
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(0);
    h.advance(3500); // the gateway has the callback but has not verified it
    const confirming = await poll(buyer, id);
    expect(confirming.stage).toBe('confirming');
    expect(confirming.receipt_id).toBeNull();
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE contribution_id = ?', id)).toBe(0);
    h.advance(2500);
    const done = await poll(buyer, id);
    expect(done.stage).toBe('paid');
    expect(done.receipt_id).toMatch(/^[0-9a-hjkmnp-tv-z]{20}$/);
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE contribution_id = ?', id)).toBe(1);
    const l = await ledgerOf(h, d.id);
    expect(l.totals).toMatchObject({ raised: 1500, mpesa: 1500, balance: 1500 });
    expect(l.entries[0]).toMatchObject({ type: 'M-Pesa in', amount: 1500 });
    expect(h.stub.pushes()).toBe(1);
  });

  it('applies the same success twice and keeps one receipt and one ledger entry', async () => {
    const { h, d, buyer } = await setup();
    const id = (await pay(buyer, d.id)).body.data.id as string;
    h.advance(SETTLE_MS);
    await poll(buyer, id);
    h.advance(2000);
    await poll(buyer, id);
    h.advance(2000);
    await poll(buyer, id);
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE contribution_id = ?', id)).toBe(1);
    expect(await count('SELECT COUNT(*) AS n FROM ledger_entries WHERE source_id = ?', id)).toBe(1);
    expect(
      await count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'contribution_posted' AND subject = ?", id),
    ).toBe(1);
  });

  it('polls the gateway at most about once a second per payment', async () => {
    const h = harness({ faults: true });
    const d = await makeDrive(h);
    const buyer = h.client('198.51.100.8');
    const id = (await pay(buyer, d.id)).body.data.id as string;
    const before = h.net.state.calls;
    for (let i = 0; i < 20; i++) await poll(buyer, id); // clock does not move: all inside one second
    expect(h.net.state.calls - before).toBeLessThanOrEqual(1);
    h.advance(1500);
    await poll(buyer, id);
    expect(h.net.state.calls - before).toBeLessThanOrEqual(2);
  });

  it('settles with nobody watching: the cron job applies the result', async () => {
    const { h, d, buyer } = await setup();
    const id = (await pay(buyer, d.id)).body.data.id as string;
    h.advance(SETTLE_MS + 30_000); // the contributor closed the page
    expect((await runCron(h.env, h.deps)).checked).toBeGreaterThanOrEqual(1);
    expect(
      await env.DB.prepare('SELECT status, counted FROM contributions WHERE id = ?').bind(id).first(),
    ).toMatchObject({ status: 'succeeded', counted: 1 });
  });

  it('sends the business id as a 12-character reference', async () => {
    const { h, d, buyer } = await setup();
    await pay(buyer, d.id);
    const sent = h.stub.payments()[0]!;
    expect(sent.reference).toMatch(/^HB[0-9A-Z]{10}$/);
    expect(sent.reference).toHaveLength(12);
  });
});

describe('double submit and tampering', () => {
  it('returns the same payment for the same checkout key and sends one prompt', async () => {
    const { h, d, buyer } = await setup();
    const body = { checkout_key: key(), phone: newPhone(), amount: 400, scenario: 'success' };
    const a = await buyer.post(`/api/pub/drives/${d.id}/pay`, body);
    const b = await buyer.post(`/api/pub/drives/${d.id}/pay`, body);
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(a.body.data.id).toBe(b.body.data.id);
    expect(h.stub.pushes()).toBe(1);
  });

  it('survives a burst of identical submissions in parallel: one payment, one prompt', async () => {
    const { h, d, buyer } = await setup();
    const body = { checkout_key: key(), phone: newPhone(), amount: 400, scenario: 'success' };
    const all = await Promise.all(Array.from({ length: 6 }, () => buyer.post(`/api/pub/drives/${d.id}/pay`, body)));
    expect(new Set(all.map((r) => r.body.data?.id)).size).toBe(1);
    expect(all.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    expect(h.stub.pushes()).toBe(1);
    expect(await count('SELECT COUNT(*) AS n FROM contributions WHERE drive_id = ?', d.id)).toBe(1);
  });

  it('refuses the same key with a different number or amount', async () => {
    const { d, buyer } = await setup();
    const k = key();
    const phone = newPhone();
    await buyer.post(`/api/pub/drives/${d.id}/pay`, { checkout_key: k, phone, amount: 400, scenario: 'success' });
    const other = await buyer.post(`/api/pub/drives/${d.id}/pay`, {
      checkout_key: k,
      phone,
      amount: 401,
      scenario: 'success',
    });
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('idempotency_conflict');
  });

  it('refuses a second open prompt from the same number on the same drive', async () => {
    const { h, d, buyer } = await setup();
    const phone = newPhone();
    expect((await pay(buyer, d.id, { phone })).status).toBe(201);
    const second = await pay(buyer, d.id, { phone });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('payment_open');
    expect(h.stub.pushes()).toBe(1);
  });

  it('takes whole shillings between 1 and the gateway cap, and says what to do when it is over', async () => {
    const { d, buyer } = await setup();
    for (const amount of [0, 12.5, '1,000', '', 150_001]) {
      const r = await pay(buyer, d.id, { amount });
      expect(r.status, String(amount)).toBe(422);
      expect(r.body.error.field).toBe('amount');
    }
    expect((await pay(buyer, d.id, { amount: 150_001 })).body.error.message).toMatch(/Pay in parts/);
    expect((await pay(buyer, d.id, { amount: 150_000 })).status).toBe(201);
  });

  it('refuses a number that is not a Safaricom number, and says which field', async () => {
    const { d, buyer } = await setup();
    const r = await pay(buyer, d.id, { phone: '0612345678' });
    expect(r.status).toBe(422);
    expect(r.body.error.field).toBe('phone');
  });

  it('refuses a body that is not JSON, not an object, or too large', async () => {
    const { d, buyer } = await setup();
    expect((await buyer.post(`/api/pub/drives/${d.id}/pay`, 'nope')).status).toBe(400);
    expect((await buyer.post(`/api/pub/drives/${d.id}/pay`, '[1]')).status).toBe(400);
    expect((await buyer.post(`/api/pub/drives/${d.id}/pay`, JSON.stringify({ x: 'y'.repeat(9000) }))).status).toBe(413);
  });

  it('refuses a drive id that was not issued here before reading the database', async () => {
    const { buyer } = await setup();
    expect((await buyer.post('/api/pub/drives/aaaaaaaaaaaaaaaaaaaa/pay', { checkout_key: key() })).status).toBe(404);
    expect((await buyer.get('/api/pub/drives/not-an-id')).status).toBe(404);
  });
});

describe('what the gateway says is the truth', () => {
  async function run(scenario: string) {
    const { h, d, buyer } = await setup();
    const id = (await pay(buyer, d.id, { scenario })).body.data.id as string;
    h.advance(SETTLE_MS);
    await poll(buyer, id);
    h.advance(2000);
    return { h, d, buyer, id, view: await poll(buyer, id) };
  }

  it.each([
    ['insufficient_funds', 'failed'],
    ['wrong_pin', 'failed'],
    ['cancelled_by_user', 'cancelled'],
    ['callback_then_query_disagree', 'needs_review'],
  ])('%s becomes %s and never reaches the ledger', async (scenario, stage) => {
    const { view, id, h, d } = await run(scenario);
    expect(view.stage).toBe(stage);
    expect(view.receipt_id).toBeNull();
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE contribution_id = ?', id)).toBe(0);
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(0);
  });

  it('a prompt nobody answers times out and offers a retry', async () => {
    const { h, buyer, id } = await run('timeout_no_callback');
    h.advance(90_000);
    const v = await poll(buyer, id);
    expect(v.stage).toBe('timed_out');
    expect(v.can_retry).toBe(true);
  });

  it('a late success goes to review: it is never applied automatically', async () => {
    const { h, d, buyer, id } = await run('late_success');
    h.advance(95_000);
    expect((await poll(buyer, id)).stage).toBe('timed_out');
    h.advance(20_000);
    const v = await poll(buyer, id);
    expect(v.stage).toBe('needs_review');
    expect(v.receipt_id).toBeNull();
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE contribution_id = ?', id)).toBe(0);
    expect(await count('SELECT counted AS n FROM contributions WHERE id = ?', id)).toBe(0);
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(0);
  });

  it('a duplicate callback produces one payment, one receipt and one ledger entry', async () => {
    const { view, id } = await run('duplicate_callback');
    expect(view.stage).toBe('paid');
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE contribution_id = ?', id)).toBe(1);
    expect(await count('SELECT COUNT(*) AS n FROM ledger_entries WHERE source_id = ?', id)).toBe(1);
  });

  it('a gateway amount that differs from what was asked goes to review, never to paid', async () => {
    const base = harness().stub.client;
    const tampering = {
      ...base,
      getPayment: async (id: string) => {
        const r = await base.getPayment(id);
        return r.kind === 'payment' ? { ...r, payment: { ...r.payment, amount: 1 } } : r;
      },
    };
    const h = harness({ gateway: tampering });
    const d = await makeDrive(h);
    const buyer = h.client('198.51.100.9');
    const id = (await pay(buyer, d.id, { amount: 800 })).body.data.id as string;
    h.advance(SETTLE_MS);
    expect((await poll(buyer, id)).stage).toBe('needs_review');
    const row = await env.DB.prepare('SELECT flags, counted FROM contributions WHERE id = ?').bind(id).first<any>();
    expect(JSON.parse(row.flags)).toContain('amount_mismatch');
    expect(row.counted).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM ledger_entries WHERE source_id = ?', id)).toBe(0);
  });

  it('the same M-Pesa receipt on a second payment is held for a person, never posted twice', async () => {
    const { h, d, buyer } = await setup();
    const first = (await pay(buyer, d.id, { amount: 300 })).body.data.id as string;
    h.advance(SETTLE_MS);
    await poll(buyer, first);
    const receipt = (await env.DB.prepare('SELECT mpesa_receipt AS r FROM contributions WHERE id = ?')
      .bind(first)
      .first<{ r: string }>())!.r;
    // A gateway double that gives every later success the same M-Pesa receipt number (a bug at the other end).
    const base = h.stub.client;
    h.deps.gateway = () => ({
      ...base,
      getPayment: async (id: string) => {
        const r = await base.getPayment(id);
        return r.kind === 'payment' && r.payment.status === 'succeeded'
          ? { ...r, payment: { ...r.payment, mpesa_receipt: receipt } }
          : r;
      },
    });
    const second = (await pay(h.client('198.51.100.10'), d.id, { amount: 300 })).body.data.id as string;
    h.advance(SETTLE_MS);
    expect((await poll(h.client('198.51.100.10'), second)).stage).toBe('needs_review');
    expect(
      JSON.parse(
        (await env.DB.prepare('SELECT flags FROM contributions WHERE id = ?').bind(second).first<{ flags: string }>())!
          .flags,
      ),
    ).toContain('duplicate_receipt');
    expect(await count("SELECT COUNT(*) AS n FROM ledger_entries WHERE drive_id = ? AND kind = 'mpesa_in'", d.id)).toBe(
      1,
    );
    expect(await count('SELECT COUNT(*) AS n FROM receipts WHERE drive_id = ?', d.id)).toBe(1);
  });

  it('stores nothing a receipt needs until the gateway has said succeeded', async () => {
    const { h, d, buyer } = await setup();
    const id = (await pay(buyer, d.id)).body.data.id as string;
    h.advance(3500);
    await poll(buyer, id);
    expect(
      await env.DB.prepare('SELECT status, mpesa_receipt, counted FROM contributions WHERE id = ?').bind(id).first(),
    ).toMatchObject({ status: 'pending', mpesa_receipt: null, counted: 0 });
  });
});

describe('the browser reloads or goes away mid-payment', () => {
  it('a reload re-reads the same payment by id and the cron settles it if nobody does', async () => {
    const { h, d, buyer } = await setup();
    const id = (await pay(buyer, d.id)).body.data.id as string;
    const reloaded = h.client('198.51.100.77'); // another connection, same id: the id is the capability
    expect((await poll(reloaded, id)).stage).toBe('pending');
    h.advance(SETTLE_MS + 30_000);
    await runCron(h.env, h.deps);
    expect((await poll(reloaded, id)).stage).toBe('paid');
  });

  it('refuses a payment id that is not one of ours', async () => {
    const { buyer } = await setup();
    expect((await buyer.get('/api/pub/contributions/con_000000000000000000000000')).status).toBe(404);
    expect((await buyer.get('/api/pub/contributions/..%2F..')).status).toBe(404);
  });
});

describe('scenarios are demo only', () => {
  it('refuses a scenario outside demo mode or an unknown scenario', async () => {
    const { buyer, d } = await setup();
    expect((await pay(buyer, d.id, { scenario: 'does_not_exist' })).status).toBe(422);
    const h2 = harness({ env: { DEMO_MODE: 'false' } });
    const d2 = await makeDrive(h2);
    const r = await pay(h2.client('198.51.100.20'), d2.id, { scenario: 'success' });
    expect(r.status).toBe(422);
    expect(r.body.error.field).toBe('scenario');
    expect((await pay(h2.client('198.51.100.21'), d2.id, { scenario: undefined })).status).toBe(201);
  });
});
