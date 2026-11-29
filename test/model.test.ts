import { env } from 'cloudflare:workers';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Role } from '../worker/domain/approval';
import { booksBalance, totals, type LedgerEntry } from '../worker/domain/ledger';
import {
  decideCash,
  decideSpend,
  harness,
  ledgerOf,
  makeDrive,
  paid,
  pledge,
  proposeSpend,
  recordCash,
  type Harness,
  type TestDrive,
} from './helpers';

/**
 * Model-based property test: random sequences of real API calls against the real database, with the invariants checked
 * after EVERY step. The pure functions in worker/domain are the oracle for the figures; the SQL is the system under test.
 */
type Cmd =
  | { t: 'cash'; amount: number; decider: Role; decision: 'approve' | 'reject' }
  | { t: 'mpesa'; amount: number }
  | { t: 'spend'; amount: number; decider: Role; decision: 'approve' | 'reject' }
  | { t: 'pledge'; amount: number; pay: number };

const role = fc.constantFrom<Role>('chair', 'treasurer', 'secretary', 'signatory');
const decision = fc.constantFrom<'approve' | 'reject'>('approve', 'approve', 'reject');
const cmd: fc.Arbitrary<Cmd> = fc.oneof(
  fc.record({ t: fc.constant('cash' as const), amount: fc.integer({ min: 1, max: 5000 }), decider: role, decision }),
  fc.record({ t: fc.constant('mpesa' as const), amount: fc.integer({ min: 1, max: 3000 }) }),
  fc.record({ t: fc.constant('spend' as const), amount: fc.integer({ min: 1, max: 6000 }), decider: role, decision }),
  fc.record({
    t: fc.constant('pledge' as const),
    amount: fc.integer({ min: 100, max: 4000 }),
    pay: fc.integer({ min: 1, max: 4000 }),
  }),
);

async function checkInvariants(h: Harness, d: TestDrive) {
  const l = await ledgerOf(h, d.id);
  const rows = await env.DB.prepare(
    `SELECT id, kind, debit_account AS debit, credit_account AS credit, amount, at FROM ledger_entries WHERE drive_id = ? ORDER BY id`,
  )
    .bind(d.id)
    .all<LedgerEntry>();
  const t = totals(rows.results);
  // Figures shown publicly are the pure functions of the entries.
  expect(l.totals.raised).toBe(t.raised);
  expect(l.totals.spent).toBe(t.spent);
  expect(l.totals.balance).toBe(t.balance);
  expect(l.totals.balance).toBe(l.totals.raised - l.totals.spent);
  expect(l.totals.balance).toBeGreaterThanOrEqual(0);
  expect(booksBalance(rows.results)).toBe(true);
  expect(l.reconciles).toBe(true);
  for (const e of l.entries) expect(e.balance_after).toBeGreaterThanOrEqual(0); // never below zero at any point in the history
  // Every cash entry and spend in the ledger has an approval by someone who is not its author (or counter).
  const bad = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM ledger_entries l
     LEFT JOIN cash_entries c ON l.source_type = 'cash' AND c.id = l.source_id
     LEFT JOIN disbursements s ON l.source_type = 'disbursement' AND s.id = l.source_id
     LEFT JOIN approvals a ON a.subject_id = l.source_id AND a.decision = 'approve'
     WHERE l.drive_id = ? AND l.source_type IN ('cash', 'disbursement')
       AND (a.id IS NULL OR a.approver_member_id = COALESCE(c.recorded_by, s.proposed_by) OR a.approver_member_id = COALESCE(c.counted_by, ''))`,
  )
    .bind(d.id)
    .first<{ n: number }>();
  expect(bad!.n).toBe(0);
  // Pledges: fulfilment never exceeds a pledge, and everything paid is fulfilment or a gift.
  const desk = (await (await d.as('treasurer')).get(`/api/d/${d.id}/desk`)).body.data;
  for (const p of desk.pledges) {
    expect(p.fulfilled).toBeLessThanOrEqual(p.amount);
    expect(p.remaining).toBe(p.amount - p.fulfilled);
  }
  const counted = await env.DB.prepare(
    `SELECT (SELECT COALESCE(SUM(amount), 0) FROM contributions WHERE drive_id = ?1 AND counted = 1) + (SELECT COALESCE(SUM(amount), 0) FROM cash_entries WHERE drive_id = ?1 AND status = 'approved') AS total`,
  )
    .bind(d.id)
    .first<{ total: number }>();
  expect(counted!.total).toBe(l.totals.raised);
  expect(desk.money.raised).toBe(l.totals.raised);
}

describe('random sequences (model-based)', () => {
  it('keep every ledger invariant after every step', { timeout: 240_000 }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(cmd, { minLength: 1, maxLength: 14 }), async (cmds) => {
        const h = harness();
        const d = await makeDrive(h);
        for (const c of cmds) {
          if (c.t === 'cash') {
            const r = await recordCash(await d.as('treasurer'), d, { amount: c.amount });
            expect(r.status).toBe(201);
            const out = await decideCash(await d.as(c.decider), d, r.body.data.id, c.decision);
            // The recorder and the member who counted it (the secretary) are refused; anyone else is accepted.
            expect(out.status).toBe(c.decider === 'treasurer' || c.decider === 'secretary' ? 403 : 200);
          } else if (c.t === 'mpesa') {
            await paid(h, d.id, { amount: c.amount });
          } else if (c.t === 'spend') {
            const r = await proposeSpend(await d.as('treasurer'), d, { amount: c.amount });
            if (r.status === 201) {
              const out = await decideSpend(await d.as(c.decider), d, r.body.data.id, c.decision);
              if (c.decider === 'treasurer') expect(out.status).toBe(403);
              else expect([200, 422]).toContain(out.status);
            } else expect(r.body.error.code).toBe('exceeds_balance');
          } else {
            const p = await pledge(h.client(), d.id, { amount: c.amount });
            expect(p.status).toBe(201);
            await paid(h, d.id, { amount: c.pay, pledge_id: p.body.data.id });
          }
          await checkInvariants(h, d);
        }
      }),
      { numRuns: 12 },
    );
  });

  it('uses the injected clock, so results do not depend on the day the suite runs', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const r = await recordCash(await d.as('treasurer'), d, { amount: 10 });
    await decideCash(await d.as('chair'), d, r.body.data.id);
    const row = await env.DB.prepare('SELECT at FROM ledger_entries WHERE drive_id = ?')
      .bind(d.id)
      .first<{ at: number }>();
    expect(row!.at).toBe(h.clock.now);
  });
});
