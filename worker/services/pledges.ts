/** Pledges: a promise to pay, made without an account. The signed id in the URL is the pledger's capability. */
import { cleanName, promiseDateProblem } from '../domain/drive-rules';
import { newSignedId, isSignedId } from '../domain/ids';
import { daysLeft } from '../domain/ledger';
import { allocate } from '../domain/pledges';
import { checkWholeKes } from '../../shared/money';
import { normalisePhone, maskPhone } from '../../shared/phone';
import { nairobiDate } from '../../shared/time';
import { auditStmt } from '../lib/audit';
import { hashPhone } from '../lib/crypto';
import { ApiError } from '../lib/http';
import { countSince, hitStmt, LIMITS } from '../lib/ratelimit';
import type { DriveRow } from '../types';
import { intake, type DriveCtx } from './drives';
import { getDrive } from './state';

export interface PledgeDbRow {
  id: string;
  drive_id: string;
  amount: number;
  name: string | null;
  show_name: number;
  promise_date: string;
  phone_hash: string | null;
  status: 'active' | 'withdrawn';
  client_key: string;
  created_at: number;
}

export interface PledgeInput {
  client_key: string;
  amount: unknown;
  name?: unknown;
  show_name?: unknown;
  promise_date: unknown;
  phone: unknown;
}

async function assertPledgeRate(ctx: DriveCtx, driveId: string): Promise<void> {
  const now = ctx.now();
  const checks: [string, { max: number; windowMs: number }, string][] = [
    [`pledge-address:${ctx.ipHash}`, LIMITS.pledgesPerAddress, 'pledges from this connection'],
    [`pledge-drive:${driveId}`, LIMITS.pledgesPerDrive, 'pledges on this drive'],
  ];
  const counts = await Promise.all(checks.map(([b, l]) => countSince(ctx.db, b, now - l.windowMs)));
  for (const [i, [, l, what]] of checks.entries()) {
    const c = counts[i]!;
    if (c.count >= l.max)
      throw new ApiError(
        429,
        'rate_limited',
        `Too many ${what}. Wait a few minutes.`,
        undefined,
        Math.max(1, Math.ceil(((c.oldest ?? now) + l.windowMs - now) / 1000)),
      );
  }
}

export function pledgeRefusal(reason: string | null): ApiError {
  if (reason === 'closed')
    return new ApiError(409, 'drive_closed', 'This drive is closed. It no longer takes pledges.');
  if (reason === 'held')
    return new ApiError(
      409,
      'drive_held',
      'This drive is paused while it is checked. It is not taking pledges or payments.',
    );
  return new ApiError(
    409,
    'deadline_passed',
    'The deadline has passed, so new pledges are closed. You can still give.',
  );
}

function replayPledge(
  p: PledgeDbRow,
  amount: number,
  promiseDate: string,
  phoneHash: string,
): { pledge: PledgeDbRow; created: boolean } {
  if (p.amount !== amount || p.promise_date !== promiseDate || (p.phone_hash !== null && p.phone_hash !== phoneHash))
    throw new ApiError(
      409,
      'idempotency_conflict',
      'This pledge was already made with different details. Start again.',
    );
  return { pledge: p, created: false };
}

/** Makes a pledge. Returns the stored pledge and whether this call created it (false for a replay of the same key). */
export async function createPledge(
  ctx: DriveCtx,
  drive: DriveRow,
  input: PledgeInput,
): Promise<{ pledge: PledgeDbRow; created: boolean }> {
  const { db, cfg } = ctx;
  const phone = typeof input.phone === 'string' ? normalisePhone(input.phone) : null;
  if (!phone)
    throw new ApiError(
      422,
      'validation_error',
      'Enter a Safaricom number: 07XXXXXXXX, 01XXXXXXXX or 2547XXXXXXXX.',
      'phone',
    );
  const amount = checkWholeKes(input.amount, 1, 1_000_000);
  if (!amount.ok)
    throw new ApiError(
      422,
      'validation_error',
      amount.reason === 'too_large'
        ? 'A pledge can be at most KES 1,000,000.'
        : 'Enter the pledge in whole shillings, digits only.',
      'amount',
    );
  const name = cleanName(input.name);
  const showName = input.show_name === true;
  if (showName && !name)
    throw new ApiError(422, 'validation_error', 'Enter a name to show it, or choose Anonymous.', 'name');

  const phoneHash = await hashPhone(cfg.dataSecret, phone);
  const existing = await db
    .prepare('SELECT * FROM pledges WHERE drive_id = ? AND client_key = ?')
    .bind(drive.id, input.client_key)
    .first<PledgeDbRow>();
  if (existing) return replayPledge(existing, amount.amount, input.promise_date as string, phoneHash);

  // The deadline and hold are checked before the promise date, so "the deadline has passed" is what a late visitor reads.
  const fresh = (await getDrive(db, drive.id)) ?? drive;
  const open = intake(fresh, daysLeft(fresh.deadline, nairobiDate(ctx.now())));
  if (!open.pledges) throw pledgeRefusal(open.reason);
  const dateProblem = promiseDateProblem(input.promise_date, nairobiDate(ctx.now()), drive.deadline);
  if (dateProblem) throw new ApiError(422, 'validation_error', dateProblem, 'promise_date');
  await assertPledgeRate(ctx, drive.id);

  const now = ctx.now();
  const id = await newSignedId(cfg.signingSecret, 'pledge');
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO pledges (id, drive_id, amount, name, show_name, promise_date, phone_hash, phone_masked, status, client_key, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        )
        .bind(
          id,
          drive.id,
          amount.amount,
          name,
          showName ? 1 : 0,
          input.promise_date,
          phoneHash,
          maskPhone(phone),
          input.client_key,
          now,
        ),
      hitStmt(db, `pledge-address:${ctx.ipHash}`, now),
      hitStmt(db, `pledge-drive:${drive.id}`, now),
      auditStmt(db, now, {
        driveId: drive.id,
        actorId: null,
        action: 'pledge_created',
        subject: id,
        detail: { amount: amount.amount },
        ipHash: ctx.ipHash,
      }),
    ]);
  } catch (e) {
    const raced = await db
      .prepare('SELECT * FROM pledges WHERE drive_id = ? AND client_key = ?')
      .bind(drive.id, input.client_key)
      .first<PledgeDbRow>();
    if (raced) return replayPledge(raced, amount.amount, input.promise_date as string, phoneHash);
    if (e instanceof Error && e.message.includes('drive_closed')) throw pledgeRefusal('closed');
    throw e;
  }
  return { pledge: (await getPledge(db, id))!, created: true };
}

export async function getPledge(db: D1Database, id: string): Promise<PledgeDbRow | null> {
  return db.prepare('SELECT * FROM pledges WHERE id = ?').bind(id).first<PledgeDbRow>();
}

/** The pledger's own view of a pledge: what they promised, what has been paid, what is left. */
export async function pledgeView(ctx: DriveCtx, id: string) {
  const { db, cfg } = ctx;
  if (!(await isSignedId(cfg.signingSecret, 'pledge', id))) throw new ApiError(404, 'not_found', 'No such pledge.');
  const p = await getPledge(db, id);
  if (!p) throw new ApiError(404, 'not_found', 'No such pledge.');
  const drive = (await getDrive(db, p.drive_id))!;
  const paid = await db
    .prepare(
      `SELECT amount, at FROM (
         SELECT amount, settled_at AS at FROM contributions WHERE pledge_id = ? AND counted = 1
         UNION ALL SELECT amount, decided_at AS at FROM cash_entries WHERE pledge_id = ? AND status = 'approved'
       ) ORDER BY at`,
    )
    .bind(id, id)
    .all<{ amount: number; at: number }>();
  const view = allocate(
    [{ id: p.id, amount: p.amount, promiseDate: p.promise_date, status: p.status }],
    paid.results.map((x) => ({ pledgeId: p.id, amount: x.amount })),
    nairobiDate(ctx.now()),
  ).pledges[0]!;
  const open = intake(drive, daysLeft(drive.deadline, nairobiDate(ctx.now())));
  return {
    id: p.id,
    amount: p.amount,
    promise_date: p.promise_date,
    status: p.status,
    name: p.name,
    show_name: p.show_name === 1,
    paid: view.paid,
    fulfilled: view.fulfilled,
    gift: view.gift,
    remaining: view.remaining,
    state: view.state,
    timing: view.timing,
    payments: paid.results.map((x) => ({ amount: x.amount, at: new Date(x.at).toISOString() })),
    drive: { id: drive.id, title: drive.title, status: drive.status, accepts_payments: open.payments },
  };
}

/**
 * The pledger takes back a pledge and erases their number and name. On a closed drive the pledge itself stays in the
 * final report (the report must not change after closing), so only the personal details are erased.
 */
export async function withdrawPledge(ctx: DriveCtx, id: string): Promise<{ withdrawn: boolean; erased: boolean }> {
  const { db, cfg } = ctx;
  if (!(await isSignedId(cfg.signingSecret, 'pledge', id))) throw new ApiError(404, 'not_found', 'No such pledge.');
  const p = await getPledge(db, id);
  if (!p) throw new ApiError(404, 'not_found', 'No such pledge.');
  const drive = (await getDrive(db, p.drive_id))!;
  const now = ctx.now();
  const closed = drive.status === 'closed';
  await db.batch([
    db
      .prepare(
        `UPDATE pledges SET status = CASE WHEN ? = 1 THEN status ELSE 'withdrawn' END,
           withdrawn_at = CASE WHEN ? = 1 OR status = 'withdrawn' THEN withdrawn_at ELSE ? END,
           name = NULL, show_name = 0, phone_hash = NULL, phone_masked = NULL
         WHERE id = ?`,
      )
      .bind(closed ? 1 : 0, closed ? 1 : 0, now, id),
    auditStmt(db, now, {
      driveId: p.drive_id,
      actorId: null,
      action: closed ? 'pledge_erased' : 'pledge_withdrawn',
      subject: id,
      ipHash: ctx.ipHash,
    }),
  ]);
  return { withdrawn: !closed, erased: true };
}
