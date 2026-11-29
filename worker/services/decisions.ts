/**
 * Cash received, spending and closing: the things that need two different committee members.
 *
 * One person proposes (or records), a different person decides. Each decision is ONE database batch, which D1 runs as a
 * transaction, and the rules are enforced by the database as well as checked here first:
 *   - `approvals` has a unique key per subject, so of two racing decisions exactly one is written;
 *   - the approval trigger refuses the author (and, for cash, the member who counted it);
 *   - the ledger trigger refuses an entry that would take the pot below zero, an entry on a closed drive, and an entry
 *     without a matching approval.
 * If any statement in the batch fails, none of it happens: a refused approval leaves the proposal waiting.
 */
import { checkWholeKes, kesText } from '../../shared/money';
import { mayDecide, mayPropose, REFUSAL_TEXT, type Refusal, type SubjectType } from '../domain/approval';
import { cleanText, LIMITS as FIELD_LIMITS } from '../domain/drive-rules';
import { isSignedId } from '../domain/ids';
import { canSpend, potBalance } from '../domain/ledger';
import { auditStmt } from '../lib/audit';
import { randomId } from '../lib/crypto';
import { dbRule } from '../lib/dberr';
import { ApiError } from '../lib/http';
import { countSince, hitStmt, LIMITS } from '../lib/ratelimit';
import type { Seat } from '../types';
import type { DriveCtx } from './drives';
import { ledgerRows } from './state';

export interface CashRow {
  id: string;
  drive_id: string;
  amount: number;
  given_by: string;
  show_name: number;
  pledge_id: string | null;
  source_contribution_id: string | null;
  recorded_by: string;
  counted_by: string;
  note: string | null;
  status: 'proposed' | 'approved' | 'rejected';
  client_key: string;
  created_at: number;
  decided_at: number | null;
}

export interface SpendRow {
  id: string;
  drive_id: string;
  amount: number;
  payee: string;
  purpose: string;
  evidence_ref: string;
  proposed_by: string;
  status: 'proposed' | 'approved' | 'rejected';
  client_key: string;
  created_at: number;
  decided_at: number | null;
}

export interface ClosureRow {
  id: string;
  drive_id: string;
  disposition: 'returned' | 'carried';
  carried_to: string | null;
  proposed_by: string;
  status: 'proposed' | 'approved' | 'rejected';
  created_at: number;
  decided_at: number | null;
}

const forbidden = (msg: string) => new ApiError(403, 'forbidden', msg);
const closedError = () => new ApiError(409, 'drive_closed', 'This drive is closed. It no longer takes entries.');

async function assertEntryRate(ctx: DriveCtx, userId: string): Promise<void> {
  const { windowMs, max } = LIMITS.entriesPerUser;
  const now = ctx.now();
  const c = await countSince(ctx.db, `entry:${userId}`, now - windowMs);
  if (c.count >= max)
    throw new ApiError(
      429,
      'rate_limited',
      'You have made many entries in a short time. Wait a few minutes.',
      undefined,
      Math.max(1, Math.ceil(((c.oldest ?? now) + windowMs - now) / 1000)),
    );
}

export async function currentBalance(db: D1Database, driveId: string): Promise<number> {
  return potBalance(await ledgerRows(db, driveId));
}

const requireOpen = (seat: Seat): void => {
  if (seat.drive.status !== 'open') throw closedError();
};

/* ------------------------------------------------------------------ cash */

export interface CashInput {
  client_key: string;
  amount: unknown;
  given_by: unknown;
  show_name?: unknown;
  counted_by: unknown;
  pledge_id?: unknown;
  note?: unknown;
}

/** The treasurer records cash received. It counts only after a different member approves it. */
export async function recordCash(
  ctx: DriveCtx,
  seat: Seat,
  input: CashInput,
): Promise<{ entry: CashRow; created: boolean }> {
  const { db, cfg } = ctx;
  const { member, drive } = seat;
  if (!mayPropose('cash', member.role)) throw forbidden('Only the treasurer records cash.');
  const existing = await db
    .prepare('SELECT * FROM cash_entries WHERE drive_id = ? AND client_key = ?')
    .bind(drive.id, input.client_key)
    .first<CashRow>();
  if (existing) {
    if (existing.amount !== input.amount)
      throw new ApiError(409, 'idempotency_conflict', 'This entry was already recorded with a different amount.');
    return { entry: existing, created: false };
  }
  requireOpen(seat);
  const amount = checkWholeKes(input.amount, 1, FIELD_LIMITS.cashMax);
  if (!amount.ok)
    throw new ApiError(422, 'validation_error', 'Enter the cash in whole shillings, digits only.', 'amount');
  const givenBy = cleanText(input.given_by).slice(0, 40);
  if (givenBy.length < 1)
    throw new ApiError(422, 'validation_error', 'Say who gave it. Use Anonymous if they prefer.', 'given_by');
  const showName = input.show_name === true && givenBy.toLowerCase() !== 'anonymous';
  const counter =
    typeof input.counted_by === 'string'
      ? await db
          .prepare('SELECT id FROM committee_members WHERE id = ? AND drive_id = ?')
          .bind(input.counted_by, drive.id)
          .first<{ id: string }>()
      : null;
  if (!counter)
    throw new ApiError(422, 'validation_error', 'Choose the committee member who counted it.', 'counted_by');
  let pledgeId: string | null = null;
  if (input.pledge_id !== undefined && input.pledge_id !== null && input.pledge_id !== '') {
    const pid = input.pledge_id;
    const ok =
      typeof pid === 'string' &&
      (await isSignedId(cfg.signingSecret, 'pledge', pid)) &&
      (await db
        .prepare(`SELECT 1 AS x FROM pledges WHERE id = ? AND drive_id = ? AND status = 'active'`)
        .bind(pid, drive.id)
        .first());
    if (!ok) throw new ApiError(422, 'validation_error', 'That pledge was not found on this drive.', 'pledge_id');
    pledgeId = pid as string;
  }
  const note = cleanText(input.note).slice(0, FIELD_LIMITS.note) || null;
  await assertEntryRate(ctx, member.user_id);

  const now = ctx.now();
  const id = randomId('csh', 12);
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO cash_entries (id, drive_id, amount, given_by, show_name, pledge_id, recorded_by, counted_by, note,
             status, client_key, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?)`,
        )
        .bind(
          id,
          drive.id,
          amount.amount,
          givenBy,
          showName ? 1 : 0,
          pledgeId,
          member.id,
          counter.id,
          note,
          input.client_key,
          now,
        ),
      hitStmt(db, `entry:${member.user_id}`, now),
      auditStmt(db, now, {
        driveId: drive.id,
        actorId: member.user_id,
        action: 'cash_recorded',
        subject: id,
        detail: { amount: amount.amount, counted_by: counter.id },
        ipHash: ctx.ipHash,
      }),
    ]);
  } catch (e) {
    if (dbRule(e) === 'drive_closed') throw closedError();
    const raced = await db
      .prepare('SELECT * FROM cash_entries WHERE drive_id = ? AND client_key = ?')
      .bind(drive.id, input.client_key)
      .first<CashRow>();
    if (raced) return { entry: raced, created: false };
    throw e;
  }
  return {
    entry: (await db.prepare('SELECT * FROM cash_entries WHERE id = ?').bind(id).first<CashRow>())!,
    created: true,
  };
}

/* -------------------------------------------------------------- spending */

export interface SpendInput {
  client_key: string;
  amount: unknown;
  payee: unknown;
  purpose: unknown;
  evidence_ref: unknown;
}

/** The treasurer proposes spending. It can never be more than the money received minus the money already spent. */
export async function proposeSpend(
  ctx: DriveCtx,
  seat: Seat,
  input: SpendInput,
): Promise<{ spend: SpendRow; created: boolean }> {
  const { db } = ctx;
  const { member, drive } = seat;
  if (!mayPropose('disbursement', member.role)) throw forbidden('Only the treasurer proposes spending.');
  const existing = await db
    .prepare('SELECT * FROM disbursements WHERE drive_id = ? AND client_key = ?')
    .bind(drive.id, input.client_key)
    .first<SpendRow>();
  if (existing) {
    if (existing.amount !== input.amount)
      throw new ApiError(409, 'idempotency_conflict', 'This spending was already proposed with a different amount.');
    return { spend: existing, created: false };
  }
  requireOpen(seat);
  const amount = checkWholeKes(input.amount, 1, FIELD_LIMITS.spendMax);
  if (!amount.ok)
    throw new ApiError(422, 'validation_error', 'Enter the amount in whole shillings, digits only.', 'amount');
  const payee = cleanText(input.payee);
  if (payee.length < 2 || payee.length > FIELD_LIMITS.payee)
    throw new ApiError(422, 'validation_error', `Say who is paid, in 2 to ${FIELD_LIMITS.payee} characters.`, 'payee');
  const purpose = cleanText(input.purpose);
  if (purpose.length < 3 || purpose.length > FIELD_LIMITS.spendPurpose)
    throw new ApiError(
      422,
      'validation_error',
      `Say what it is for, in 3 to ${FIELD_LIMITS.spendPurpose} characters.`,
      'purpose',
    );
  const evidence = cleanText(input.evidence_ref);
  if (evidence.length < 2 || evidence.length > FIELD_LIMITS.evidence)
    throw new ApiError(422, 'validation_error', 'Give the receipt or invoice number that backs it.', 'evidence_ref');
  const balance = await currentBalance(db, drive.id);
  if (!canSpend(balance, amount.amount))
    throw new ApiError(
      422,
      'exceeds_balance',
      `The balance is ${kesText(balance)}. You cannot spend more than has been received.`,
      'amount',
    );
  await assertEntryRate(ctx, member.user_id);

  const now = ctx.now();
  const id = randomId('dsb', 12);
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO disbursements (id, drive_id, amount, payee, purpose, evidence_ref, proposed_by, status, client_key, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?)`,
        )
        .bind(id, drive.id, amount.amount, payee, purpose, evidence, member.id, input.client_key, now),
      hitStmt(db, `entry:${member.user_id}`, now),
      auditStmt(db, now, {
        driveId: drive.id,
        actorId: member.user_id,
        action: 'spend_proposed',
        subject: id,
        detail: { amount: amount.amount },
        ipHash: ctx.ipHash,
      }),
    ]);
  } catch (e) {
    if (dbRule(e) === 'drive_closed') throw closedError();
    const raced = await db
      .prepare('SELECT * FROM disbursements WHERE drive_id = ? AND client_key = ?')
      .bind(drive.id, input.client_key)
      .first<SpendRow>();
    if (raced) return { spend: raced, created: false };
    throw e;
  }
  return {
    spend: (await db.prepare('SELECT * FROM disbursements WHERE id = ?').bind(id).first<SpendRow>())!,
    created: true,
  };
}

/* --------------------------------------------------------------- closing */

export interface ClosureInput {
  disposition: unknown;
  carried_to?: unknown;
}

/** The chair proposes closing the drive, with a decision about any balance. A different member approves. */
export async function proposeClosure(ctx: DriveCtx, seat: Seat, input: ClosureInput): Promise<ClosureRow> {
  const { db } = ctx;
  const { member, drive } = seat;
  if (!mayPropose('closure', member.role)) throw forbidden('Only the chair proposes closing the drive.');
  requireOpen(seat);
  if (input.disposition !== 'returned' && input.disposition !== 'carried')
    throw new ApiError(422, 'validation_error', 'Say what happens to any balance.', 'disposition');
  let carriedTo: string | null = null;
  if (input.disposition === 'carried') {
    carriedTo = cleanText(input.carried_to);
    if (carriedTo.length < 3 || carriedTo.length > 120)
      throw new ApiError(
        422,
        'validation_error',
        'Say which other purpose the balance goes to, in 3 to 120 characters.',
        'carried_to',
      );
  }
  const now = ctx.now();
  const id = randomId('cls', 12);
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO closures (id, drive_id, disposition, carried_to, proposed_by, status, created_at) VALUES (?, ?, ?, ?, ?, 'proposed', ?)`,
        )
        .bind(id, drive.id, input.disposition, carriedTo, member.id, now),
      auditStmt(db, now, {
        driveId: drive.id,
        actorId: member.user_id,
        action: 'closure_proposed',
        subject: id,
        detail: { disposition: input.disposition },
        ipHash: ctx.ipHash,
      }),
    ]);
  } catch (e) {
    if (dbRule(e) === 'unique')
      throw new ApiError(409, 'closing_pending', 'Closing has already been proposed. Another member has to decide it.');
    if (dbRule(e) === 'drive_closed') throw closedError();
    throw e;
  }
  return (await db.prepare('SELECT * FROM closures WHERE id = ?').bind(id).first<ClosureRow>())!;
}

/* ------------------------------------------------------------- deciding */

export type Decision = 'approve' | 'reject';

interface Subject {
  type: SubjectType;
  table: 'cash_entries' | 'disbursements' | 'closures';
  authorId: string;
  counterId?: string;
  status: 'proposed' | 'approved' | 'rejected';
  amount: number;
}

async function loadSubject(db: D1Database, seat: Seat, type: SubjectType, id: string): Promise<Subject> {
  const notFound = new ApiError(404, 'not_found', 'No such entry.');
  const driveId = seat.drive.id;
  if (type === 'cash') {
    const r = await db
      .prepare('SELECT * FROM cash_entries WHERE id = ? AND drive_id = ?')
      .bind(id, driveId)
      .first<CashRow>();
    if (!r) throw notFound;
    return {
      type,
      table: 'cash_entries',
      authorId: r.recorded_by,
      counterId: r.counted_by,
      status: r.status,
      amount: r.amount,
    };
  }
  if (type === 'disbursement') {
    const r = await db
      .prepare('SELECT * FROM disbursements WHERE id = ? AND drive_id = ?')
      .bind(id, driveId)
      .first<SpendRow>();
    if (!r) throw notFound;
    return { type, table: 'disbursements', authorId: r.proposed_by, status: r.status, amount: r.amount };
  }
  const r = await db
    .prepare('SELECT * FROM closures WHERE id = ? AND drive_id = ?')
    .bind(id, driveId)
    .first<ClosureRow>();
  if (!r) throw notFound;
  return { type, table: 'closures', authorId: r.proposed_by, status: r.status, amount: 0 };
}

function refusal(r: Refusal): ApiError {
  if (r === 'already_decided') return new ApiError(409, 'already_decided', REFUSAL_TEXT[r]);
  return new ApiError(
    r === 'not_on_committee' ? 404 : 403,
    r === 'not_on_committee' ? 'not_found' : 'forbidden',
    REFUSAL_TEXT[r],
  );
}

/**
 * A different committee member approves or rejects a proposed cash entry, spend or closing. Safe to call twice and from
 * two phones at once: exactly one decision is ever written.
 */
export async function decide(
  ctx: DriveCtx,
  seat: Seat,
  type: SubjectType,
  id: string,
  decision: Decision,
  note: string | null,
): Promise<void> {
  const { db } = ctx;
  const { member, drive } = seat;
  const subject = await loadSubject(db, seat, type, id);
  const check = mayDecide(
    { type, authorId: subject.authorId, counterId: subject.counterId, status: subject.status },
    { id: member.id, role: member.role },
  );
  if (!check.ok) throw refusal(check.reason);
  if (drive.status !== 'open') throw closedError();
  const now = ctx.now();
  const T = subject.table;
  const inDrive = `id = ? AND drive_id = ? AND status = 'proposed'`;
  const decidedByMe =
    'EXISTS (SELECT 1 FROM approvals WHERE subject_type = ? AND subject_id = ? AND approver_member_id = ? AND decision = ? AND at = ?)';
  const decidedArgs = [type, id, member.id, decision, now];

  // Closing waits until every cash entry and every spend has been decided: a closed drive could not post them later.
  const closeGuard =
    type === 'closure' && decision === 'approve'
      ? `AND NOT EXISTS (SELECT 1 FROM cash_entries WHERE drive_id = ? AND status = 'proposed')
         AND NOT EXISTS (SELECT 1 FROM disbursements WHERE drive_id = ? AND status = 'proposed')`
      : '';
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO approvals (drive_id, subject_type, subject_id, approver_member_id, decision, note, at)
         SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ${T} WHERE ${inDrive}) ${closeGuard}`,
      )
      .bind(
        drive.id,
        type,
        id,
        member.id,
        decision,
        note,
        now,
        id,
        drive.id,
        ...(closeGuard ? [drive.id, drive.id] : []),
      ),
    db
      .prepare(`UPDATE ${T} SET status = ?, decided_at = ? WHERE ${inDrive} AND ${decidedByMe}`)
      .bind(decision === 'approve' ? 'approved' : 'rejected', now, id, drive.id, ...decidedArgs),
  ];
  if (decision === 'approve') {
    const applied = `EXISTS (SELECT 1 FROM ${T} WHERE id = ? AND status = 'approved' AND decided_at = ?) AND ${decidedByMe}`;
    const appliedArgs = [id, now, ...decidedArgs];
    if (type === 'cash') {
      stmts.push(
        db
          .prepare(
            `INSERT INTO ledger_entries (drive_id, kind, debit_account, credit_account, amount, source_type, source_id, at)
             SELECT drive_id, 'cash_in', 'pot', 'in:cash', amount, 'cash', id, ? FROM cash_entries WHERE id = ? AND ${applied}`,
          )
          .bind(now, id, ...appliedArgs),
      );
    } else if (type === 'disbursement') {
      stmts.push(
        db
          .prepare(
            `INSERT INTO ledger_entries (drive_id, kind, debit_account, credit_account, amount, source_type, source_id, at)
             SELECT drive_id, 'spend', 'out:payee', 'pot', amount, 'disbursement', id, ? FROM disbursements WHERE id = ? AND ${applied}`,
          )
          .bind(now, id, ...appliedArgs),
      );
    } else {
      // Dispose of exactly what is left (nothing is posted when the pot is empty), then close the drive.
      stmts.push(
        db
          .prepare(
            `WITH b(bal) AS (SELECT COALESCE(SUM(CASE WHEN debit_account = 'pot' THEN amount ELSE -amount END), 0)
                              FROM ledger_entries WHERE drive_id = ? AND (debit_account = 'pot' OR credit_account = 'pot'))
             INSERT INTO ledger_entries (drive_id, kind, debit_account, credit_account, amount, source_type, source_id, at)
             SELECT x.drive_id, 'disposition', 'out:balance', 'pot', b.bal, 'closure', x.id, ?
             FROM closures x, b WHERE x.id = ? AND b.bal > 0 AND ${applied}`,
          )
          .bind(drive.id, now, id, ...appliedArgs),
        db
          .prepare(`UPDATE drives SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'open' AND ${applied}`)
          .bind(now, drive.id, ...appliedArgs),
      );
    }
  }
  const action = type === 'cash' ? 'cash' : type === 'disbursement' ? 'spend' : 'closure';
  stmts.push(
    auditStmt(
      db,
      now,
      {
        driveId: drive.id,
        actorId: member.user_id,
        action: `${action}_${decision === 'approve' ? 'approved' : 'rejected'}`,
        subject: id,
        detail: { amount: subject.amount || undefined, by_member: member.id },
        ipHash: ctx.ipHash,
      },
      { sql: decidedByMe, args: decidedArgs },
    ),
  );

  let results: D1Result[];
  try {
    results = await db.batch(stmts);
  } catch (e) {
    switch (dbRule(e)) {
      case 'insufficient_balance': {
        const bal = await currentBalance(db, drive.id);
        throw new ApiError(
          422,
          'exceeds_balance',
          `The balance is now ${kesText(bal)}, less than this spending (${kesText(subject.amount)}). It stays waiting.`,
        );
      }
      case 'approver_is_author':
        throw forbidden(REFUSAL_TEXT.is_author);
      case 'unique':
        throw new ApiError(409, 'already_decided', REFUSAL_TEXT.already_decided);
      case 'drive_closed':
        throw closedError();
      default:
        throw e;
    }
  }
  if ((results[0]?.meta.changes ?? 0) === 0) {
    if (closeGuard) {
      const fresh = await loadSubject(db, seat, type, id);
      if (fresh.status === 'proposed')
        throw new ApiError(
          409,
          'pending_items',
          'Decide the cash entries and spending that are still waiting before closing.',
        );
    }
    throw new ApiError(409, 'already_decided', REFUSAL_TEXT.already_decided);
  }
}
