/**
 * Reads that every screen needs: the ledger rows of a drive with what to show for each, and the money figures worked out
 * from them by the pure functions in worker/domain. Nothing here writes.
 */
import { daysLeft, totals, type Account, type EntryKind, type LedgerEntry, type Totals } from '../domain/ledger';
import { allocate, type PledgeInput, type PledgeTotals, type PledgeView } from '../domain/pledges';
import { nairobiDate } from '../../shared/time';
import type { DriveRow, MemberRow } from '../types';

export interface LedgerRow extends LedgerEntry {
  sourceType: 'contribution' | 'cash' | 'disbursement' | 'closure';
  sourceId: string;
  /** A name the contributor chose to show, or null (shown as "Anonymous"). */
  who: string | null;
  code: string | null;
  payee: string | null;
  purpose: string | null;
  evidence: string | null;
  disposition: 'returned' | 'carried' | null;
  carriedTo: string | null;
}

export async function ledgerRows(db: D1Database, driveId: string): Promise<LedgerRow[]> {
  const r = await db
    .prepare(
      `SELECT l.id, l.kind, l.debit_account AS debit, l.credit_account AS credit, l.amount, l.at,
         l.source_type AS sourceType, l.source_id AS sourceId,
         CASE WHEN c.show_name = 1 THEN c.name WHEN k.show_name = 1 THEN k.given_by END AS who,
         c.contributor_code AS code, d.payee AS payee, d.purpose AS purpose, d.evidence_ref AS evidence,
         x.disposition AS disposition, x.carried_to AS carriedTo
       FROM ledger_entries l
       LEFT JOIN contributions c ON l.source_type = 'contribution' AND c.id = l.source_id
       LEFT JOIN cash_entries k ON l.source_type = 'cash' AND k.id = l.source_id
       LEFT JOIN disbursements d ON l.source_type = 'disbursement' AND d.id = l.source_id
       LEFT JOIN closures x ON l.source_type = 'closure' AND x.id = l.source_id
       WHERE l.drive_id = ? ORDER BY l.id`,
    )
    .bind(driveId)
    .all<LedgerRow>();
  return r.results.map((e) => ({
    ...e,
    kind: e.kind as EntryKind,
    debit: e.debit as Account,
    credit: e.credit as Account,
  }));
}

export interface PledgeRow {
  id: string;
  drive_id: string;
  amount: number;
  name: string | null;
  show_name: number;
  promise_date: string;
  phone_masked: string | null;
  status: 'active' | 'withdrawn';
  created_at: number;
}

export async function pledgeRows(db: D1Database, driveId: string): Promise<PledgeRow[]> {
  const r = await db
    .prepare(
      `SELECT id, drive_id, amount, name, show_name, promise_date, phone_masked, status, created_at
       FROM pledges WHERE drive_id = ? ORDER BY created_at, id`,
    )
    .bind(driveId)
    .all<PledgeRow>();
  return r.results;
}

/** Payments that count: verified M-Pesa payments that reached the ledger, and approved cash. */
export async function countedPayments(
  db: D1Database,
  driveId: string,
): Promise<{ pledgeId: string | null; amount: number }[]> {
  const r = await db
    .prepare(
      `SELECT pledge_id AS pledgeId, amount FROM contributions WHERE drive_id = ? AND counted = 1
       UNION ALL
       SELECT pledge_id AS pledgeId, amount FROM cash_entries WHERE drive_id = ? AND status = 'approved'`,
    )
    .bind(driveId, driveId)
    .all<{ pledgeId: string | null; amount: number }>();
  return r.results;
}

export interface Money extends Totals {
  pledged: number;
  outstanding: number;
  gifts: number;
  pledgeCount: number;
  target: number;
  daysLeft: number;
  today: string;
}

export interface DriveState {
  money: Money;
  ledger: LedgerRow[];
  pledges: PledgeRow[];
  pledgeViews: PledgeView[];
  pledgeTotals: PledgeTotals;
}

export async function driveState(db: D1Database, drive: DriveRow, now: number): Promise<DriveState> {
  const [ledger, pledges, paid] = await Promise.all([
    ledgerRows(db, drive.id),
    pledgeRows(db, drive.id),
    countedPayments(db, drive.id),
  ]);
  const today = nairobiDate(now);
  const inputs: PledgeInput[] = pledges.map((p) => ({
    id: p.id,
    amount: p.amount,
    promiseDate: p.promise_date,
    status: p.status,
  }));
  const alloc = allocate(inputs, paid, today);
  return {
    ledger,
    pledges,
    pledgeViews: alloc.pledges,
    pledgeTotals: alloc.totals,
    money: {
      ...totals(ledger),
      pledged: alloc.totals.pledged,
      outstanding: alloc.totals.outstanding,
      gifts: alloc.totals.gifts,
      pledgeCount: pledges.filter((p) => p.status === 'active').length,
      target: drive.target,
      daysLeft: daysLeft(drive.deadline, today),
      today,
    },
  };
}

export interface CommitteeEntry {
  member_id: string;
  user_id: string;
  name: string;
  role: MemberRow['role'];
}

export async function committeeOf(db: D1Database, driveId: string): Promise<CommitteeEntry[]> {
  const r = await db
    .prepare(
      `SELECT m.id AS member_id, m.user_id, u.name, m.role
       FROM committee_members m JOIN users u ON u.id = m.user_id WHERE m.drive_id = ?
       ORDER BY CASE m.role WHEN 'chair' THEN 1 WHEN 'treasurer' THEN 2 WHEN 'secretary' THEN 3 ELSE 4 END`,
    )
    .bind(driveId)
    .all<CommitteeEntry>();
  return r.results;
}

export async function getDrive(db: D1Database, id: string): Promise<DriveRow | null> {
  return db.prepare('SELECT * FROM drives WHERE id = ?').bind(id).first<DriveRow>();
}
