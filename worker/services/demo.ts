/**
 * Demo data: the sample drives, and the reset that puts a demo deployment back to its seed.
 *
 * A reset is only possible when DEMO_MODE is "true". It deletes every drive and everything under it, clears the
 * rate-limit counters, sessions and PIN lockouts, and makes the sample drives again through the SAME services the app
 * uses, so the sample data obeys every rule (a different member approves each cash entry and each spend). The audit log is
 * never touched: it stays append-only and gets one more entry. The delete triggers honour a flag that is raised only
 * inside the one batch that resets (migrations/0002_demo_reset.sql); the batch is a transaction, so a failure deletes
 * nothing and leaves the flag down.
 */
import { addDays, nairobiDate } from '../../shared/time';
import { nightlyResetDue } from '../domain/demo-reset';
import { codeFromProof, newSignedId, receiptProof } from '../domain/ids';
import { auditStmt } from '../lib/audit';
import { hashPhone, randomId } from '../lib/crypto';
import { ApiError } from '../lib/http';
import type { Auth, DriveRow, MemberRow, UserRow } from '../types';
import { contributorCode } from './contributions';
import { decide, proposeClosure, proposeSpend, recordCash } from './decisions';
import { createDrive, type DriveCtx } from './drives';
import { createPledge } from './pledges';

const DAY = 86_400_000;

interface SeedPledge {
  key: string;
  amount: number;
  name: string | null;
  show: boolean;
  daysAgo: number;
  promiseInDays: number;
  phone: string;
}

const SCHOOL_PLEDGES: SeedPledge[] = [
  { key: 'p1', amount: 2000, name: 'Mama Wambui', show: true, daysAgo: 9, promiseInDays: -1, phone: '0700000001' },
  { key: 'p2', amount: 5000, name: 'Baraka Traders', show: true, daysAgo: 9, promiseInDays: 3, phone: '0700000002' },
  { key: 'p3', amount: 1000, name: null, show: false, daysAgo: 8, promiseInDays: -2, phone: '0700000003' },
  { key: 'p4', amount: 10000, name: 'Alumni group', show: true, daysAgo: 8, promiseInDays: 10, phone: '0700000004' },
  { key: 'p5', amount: 3000, name: null, show: false, daysAgo: 7, promiseInDays: 0, phone: '0700000005' },
  { key: 'p6', amount: 500, name: 'Neighbour', show: false, daysAgo: 6, promiseInDays: 4, phone: '0700000006' },
  { key: 'p7', amount: 2500, name: 'Chebet', show: true, daysAgo: 6, promiseInDays: 7, phone: '0700000007' },
  { key: 'p8', amount: 1500, name: null, show: false, daysAgo: 5, promiseInDays: 14, phone: '0700000008' },
];

const at = (ctx: DriveCtx, t: number): DriveCtx => ({ ...ctx, now: () => t });

async function members(db: D1Database, driveId: string): Promise<Record<string, MemberRow>> {
  const r = await db.prepare('SELECT * FROM committee_members WHERE drive_id = ?').bind(driveId).all<MemberRow>();
  return Object.fromEntries(r.results.map((m) => [m.role, m]));
}

async function authOf(db: D1Database, id: string): Promise<Auth> {
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();
  if (!user) throw new Error(`demo user ${id} is missing: run seed/demo.sql`);
  return { sessionId: 'demo-seed', user };
}

/** A payment the way a gateway success would leave it, marked as demo history, posted through the same ledger rules. */
async function seedContribution(
  ctx: DriveCtx,
  drive: DriveRow,
  spec: {
    n: number;
    amount: number;
    name: string | null;
    show: boolean;
    pledgeId: string | null;
    t: number;
    phone: string;
  },
): Promise<void> {
  const { db, cfg } = ctx;
  const id = `con_${randomId('x', 12).slice(2)}`;
  const code = await contributorCode(cfg.dataSecret, drive.id, await hashPhone(cfg.dataSecret, spec.phone));
  const mpesa = `DEMOSEED${String(spec.n).padStart(2, '0')}`;
  const receiptId = await newSignedId(cfg.signingSecret, 'receipt');
  const proof = await receiptProof(cfg.signingSecret, {
    id: receiptId,
    contributionId: id,
    driveId: drive.id,
    amount: spec.amount,
    mpesaReceipt: mpesa,
    paidAt: spec.t,
  });
  await db.batch([
    db
      .prepare(
        `INSERT INTO contributions (id, drive_id, pledge_id, reference, checkout_key, request_hash, idempotency_key, amount,
           list_amount, name, show_name, contributor_code, phone_masked, status, confirming, flags, mpesa_receipt, counted,
           last_checked_at, version, created_at, updated_at, settled_at)
         VALUES (?, ?, ?, ?, ?, 'seed', ?, ?, ?, ?, ?, ?, ?, 'succeeded', 0, '["demo_seed"]', ?, 1, ?, 1, ?, ?, ?)`,
      )
      .bind(
        id,
        drive.id,
        spec.pledgeId,
        `HBSEED${String(spec.n).padStart(6, '0')}`,
        `seed-${id}`,
        `seed-${id}`,
        spec.amount,
        spec.amount,
        spec.name,
        spec.show ? 1 : 0,
        code,
        `07** *** 00${spec.n}`,
        mpesa,
        spec.t,
        spec.t,
        spec.t,
        spec.t,
      ),
    db
      .prepare(
        `INSERT INTO ledger_entries (drive_id, kind, debit_account, credit_account, amount, source_type, source_id, at) VALUES (?, 'mpesa_in', 'pot', 'in:mpesa', ?, 'contribution', ?, ?)`,
      )
      .bind(drive.id, spec.amount, id, spec.t),
    db
      .prepare(
        `INSERT INTO receipts (id, contribution_id, drive_id, code, drive_title, amount, mpesa_receipt, paid_at, proof) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(receiptId, id, drive.id, codeFromProof(proof), drive.title, spec.amount, mpesa, spec.t, proof),
  ]);
}

/** Makes the two sample drives. Safe to repeat only after a reset (the keys are fixed). */
export async function seedDemo(ctx: DriveCtx): Promise<{ drives: number }> {
  const { db } = ctx;
  const now = ctx.now();
  const today = nairobiDate(now);
  const seat = (m: MemberRow, d: DriveRow) => ({ member: m, drive: d });

  // Drive 1: an open school-fees drive with pledges, M-Pesa, cash and one spend, all decided by two different people.
  const wanjiru = await authOf(db, 'usr_wanjiru');
  const { drive: school } = await createDrive(at(ctx, now - 10 * DAY), wanjiru, 'seed-school-fees-0001', {
    title: 'Mwangaza Secondary bursary fund',
    purpose:
      'Fees for three Form One students whose families cannot meet the first-term bill. Every person, amount and school in this demo is invented.',
    occasion: 'school_fees',
    target: 150000,
    deadline: addDays(today, 21),
    payoutKind: 'till',
    payoutLabel: 'Till 000000 (demo)',
    committee: { chair: 'usr_wanjiru', treasurer: 'usr_otieno', secretary: 'usr_achieng', signatory: 'usr_kamau' },
  });
  for (const p of SCHOOL_PLEDGES) {
    const t = now - p.daysAgo * DAY;
    await createPledge(at(ctx, t), school, {
      client_key: `seed-${p.key}-0000000000`,
      amount: p.amount,
      name: p.name ?? undefined,
      show_name: p.show,
      promise_date: addDays(nairobiDate(t), p.daysAgo + p.promiseInDays),
      phone: p.phone,
    });
  }
  const pid = new Map(
    (
      await db
        .prepare('SELECT id, client_key FROM pledges WHERE drive_id = ?')
        .bind(school.id)
        .all<{ id: string; client_key: string }>()
    ).results.map((p) => [p.client_key, p.id]),
  );
  const mem = await members(db, school.id);
  const payments = [
    {
      n: 1,
      amount: 5000,
      name: 'Baraka Traders',
      show: true,
      pledge: 'seed-p2-0000000000',
      days: 6,
      phone: '0700000002',
    },
    { n: 2, amount: 1000, name: 'Mama Wambui', show: true, pledge: 'seed-p1-0000000000', days: 5, phone: '0700000001' },
    { n: 3, amount: 2500, name: 'Chebet', show: true, pledge: 'seed-p7-0000000000', days: 4, phone: '0700000007' },
    { n: 4, amount: 3000, name: null, show: false, pledge: null, days: 3, phone: '0700000009' },
    { n: 5, amount: 500, name: null, show: false, pledge: 'seed-p6-0000000000', days: 2, phone: '0700000006' },
  ];
  const cashSeeds = [
    { key: 'cash-1', amount: 10000, by: 'Church collection', pledge: null, days: 4 },
    { key: 'cash-2', amount: 4000, by: 'Alumni group', pledge: 'seed-p4-0000000000', days: 3 },
  ];
  // Everything is done in time order, so the ledger's order and its dates agree.
  const events: { t: number; run: () => Promise<unknown> }[] = [];
  for (const c of payments) {
    const t = now - c.days * DAY;
    events.push({
      t,
      run: () =>
        seedContribution(ctx, school, {
          n: c.n,
          amount: c.amount,
          name: c.name,
          show: c.show,
          pledgeId: c.pledge ? (pid.get(c.pledge) ?? null) : null,
          t,
          phone: c.phone,
        }),
    });
  }
  for (const c of cashSeeds) {
    const t = now - c.days * DAY;
    events.push({
      t: t + 1,
      run: async () => {
        const { entry } = await recordCash(at(ctx, t), seat(mem.treasurer!, school), {
          client_key: `seed-${c.key}-000000000`,
          amount: c.amount,
          given_by: c.by,
          show_name: c.pledge !== null,
          counted_by: mem.secretary!.id,
          pledge_id: c.pledge ? pid.get(c.pledge) : undefined,
          note: 'Counted by two people at the service',
        });
        await decide(at(ctx, t + 3_600_000), seat(mem.signatory!, school), 'cash', entry.id, 'approve', null);
      },
    });
  }
  events.push({
    t: now - 2 * DAY + 1,
    run: async () => {
      const { spend } = await proposeSpend(at(ctx, now - 2 * DAY), seat(mem.treasurer!, school), {
        client_key: 'seed-spend-1-00000000',
        amount: 20000,
        payee: 'Mwangaza Secondary bursar',
        purpose: 'First-term fees for two students',
        evidence_ref: 'Receipt MSS-4471',
      });
      await decide(
        at(ctx, now - 2 * DAY + 3_600_000),
        seat(mem.chair!, school),
        'disbursement',
        spend.id,
        'approve',
        null,
      );
    },
  });
  for (const e of events.sort((x, y) => x.t - y.t)) await e.run();

  // Drive 2: a closed drive, so the final report, the frozen ledger and a balance disposition can be seen.
  const nyambura = await authOf(db, 'usr_nyambura');
  const { drive: kit } = await createDrive(at(ctx, now - 20 * DAY), nyambura, 'seed-football-kit-0001', {
    title: 'Kiambu youth football kit',
    purpose: 'Shirts and boots for a under-15 team. Every person and amount in this demo is invented.',
    occasion: 'other',
    target: 40000,
    deadline: addDays(today, -6),
    payoutKind: 'number',
    payoutLabel: 'Phone 0700 000 000 (demo)',
    committee: { chair: 'usr_nyambura', treasurer: 'usr_mutua', secretary: 'usr_achieng', signatory: 'usr_otieno' },
  });
  const km = await members(db, kit.id);
  await seedContribution(ctx, kit, {
    n: 6,
    amount: 12000,
    name: null,
    show: false,
    pledgeId: null,
    t: now - 15 * DAY,
    phone: '0700000010',
  });
  const { entry: kitCash } = await recordCash(at(ctx, now - 14 * DAY), seat(km.treasurer!, kit), {
    client_key: 'seed-kit-cash-0000000',
    amount: 28000,
    given_by: 'Parents and neighbours',
    counted_by: km.secretary!.id,
    note: 'Counted at the match',
  });
  await decide(at(ctx, now - 14 * DAY + 3_600_000), seat(km.signatory!, kit), 'cash', kitCash.id, 'approve', null);
  const { spend: kitSpend } = await proposeSpend(at(ctx, now - 12 * DAY), seat(km.treasurer!, kit), {
    client_key: 'seed-kit-spend-000000',
    amount: 36500,
    payee: 'Kiambu Sports Supplies',
    purpose: 'Twenty shirts, twenty boots, two balls',
    evidence_ref: 'Invoice KSS-0912',
  });
  await decide(at(ctx, now - 12 * DAY + 3_600_000), seat(km.chair!, kit), 'disbursement', kitSpend.id, 'approve', null);
  const closure = await proposeClosure(at(ctx, now - 7 * DAY), seat(km.chair!, kit), { disposition: 'returned' });
  await decide(at(ctx, now - 7 * DAY + 3_600_000), seat(km.signatory!, kit), 'closure', closure.id, 'approve', null);
  return { drives: 2 };
}

const count = async (db: D1Database, table: string): Promise<number> =>
  (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

export interface ResetResult {
  removed: { drives: number; contributions: number; ledger_entries: number };
  drives: number;
}

/** Puts the demo back to its seed. `actorId` is the operator who asked, or null for the nightly run. */
export async function resetDemo(
  ctx: DriveCtx,
  actorId: string | null,
  trigger: 'manual' | 'nightly',
): Promise<ResetResult> {
  const { db, cfg } = ctx;
  if (!cfg.demoMode) throw new ApiError(404, 'not_found', 'Resetting is only available in demo mode.');
  const now = ctx.now();
  const removed = {
    drives: await count(db, 'drives'),
    contributions: await count(db, 'contributions'),
    ledger_entries: await count(db, 'ledger_entries'),
  };
  await db.batch([
    db.prepare('UPDATE demo_state SET resetting = 1 WHERE id = 1'),
    // Children before parents: the foreign keys are enforced.
    db.prepare('DELETE FROM ledger_entries'),
    db.prepare('DELETE FROM approvals'),
    db.prepare('DELETE FROM receipts'),
    db.prepare('DELETE FROM cash_entries'),
    db.prepare('DELETE FROM disbursements'),
    db.prepare('DELETE FROM closures'),
    db.prepare('DELETE FROM contributions'),
    db.prepare('DELETE FROM pledges'),
    db.prepare('DELETE FROM reports'),
    db.prepare('DELETE FROM committee_members'),
    db.prepare('DELETE FROM drives'),
    db.prepare('DELETE FROM sessions'),
    db.prepare('DELETE FROM rate_limits'),
    db.prepare('UPDATE users SET failed_count = 0, locked_until = 0'),
    db.prepare('UPDATE demo_state SET resetting = 0, last_reset_day = ? WHERE id = 1').bind(nairobiDate(now)),
    auditStmt(db, now, {
      driveId: null,
      actorId,
      action: 'demo_reset',
      detail: { trigger, removed },
      ipHash: ctx.ipHash,
    }),
  ]);
  const seeded = await seedDemo(ctx);
  return { removed, drives: seeded.drives };
}

/**
 * Called by the cron job: resets once per Nairobi day, in the first run after Nairobi midnight. Demo mode only. A
 * deployment with no drives at all is seeded on its first run instead of waiting for midnight.
 */
export async function maybeNightlyReset(ctx: DriveCtx): Promise<boolean> {
  if (!ctx.cfg.demoMode) return false;
  const row = await ctx.db
    .prepare('SELECT last_reset_day FROM demo_state WHERE id = 1')
    .first<{ last_reset_day: string | null }>();
  if (!row) return false;
  // A demo with no drives at all (a first deploy, or a reset whose seeding failed part-way) is seeded now, not at midnight.
  if ((await count(ctx.db, 'drives')) === 0) {
    await resetDemo(ctx, null, 'nightly');
    return true;
  }
  if (row.last_reset_day === null) {
    // First look at a deployment that already has data: record today and delete nothing (see nightlyResetDue).
    await ctx.db.prepare('UPDATE demo_state SET last_reset_day = ? WHERE id = 1').bind(nairobiDate(ctx.now())).run();
    return false;
  }
  if (!nightlyResetDue(row.last_reset_day, ctx.now())) return false;
  await resetDemo(ctx, null, 'nightly');
  return true;
}
