/** The public ledger, its CSV export and the final report of a closed drive. Everything is derived from the frozen rows. */
import { ledgerCsv, type CsvRow } from '../domain/csv';
import { booksBalance, potBalance, withRunningBalance } from '../domain/ledger';
import { nairobiDate } from '../../shared/time';
import type { DriveRow } from '../types';
import { committeeOf, driveState, type LedgerRow } from './state';
import type { DriveCtx } from './drives';

const iso = (ms: number) => new Date(ms).toISOString();

function line(e: LedgerRow & { balanceAfter: number }) {
  const who = `${e.who ?? 'Anonymous'}`;
  switch (e.kind) {
    case 'mpesa_in':
      return { type: 'M-Pesa in', from: `${who} (${e.code ?? 'M-Pesa'})`, to: 'Drive', note: '' };
    case 'cash_in':
      return { type: 'Cash in', from: who, to: 'Drive', note: 'Approved by a second member' };
    case 'spend':
      return { type: 'Spent', from: 'Drive', to: e.payee ?? '', note: `${e.purpose ?? ''} (ref ${e.evidence ?? ''})` };
    default:
      return {
        type: 'Balance at closing',
        from: 'Drive',
        to: e.disposition === 'carried' ? `Carried to: ${e.carriedTo ?? ''}` : 'Returned to the organiser',
        note: 'Approved by a second member',
      };
  }
}

export async function publicLedger(ctx: DriveCtx, drive: DriveRow) {
  const state = await driveState(ctx.db, drive, ctx.now());
  const m = state.money;
  const rows = withRunningBalance(state.ledger);
  const afterClose = await ctx.db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM contributions WHERE drive_id = ? AND status = 'succeeded' AND counted = 0`,
    )
    .bind(drive.id)
    .first<{ n: number; total: number }>();
  const committee = await committeeOf(ctx.db, drive.id);
  return {
    drive: {
      id: drive.id,
      title: drive.title,
      status: drive.status,
      target: drive.target,
      closed_at: drive.closed_at ? iso(drive.closed_at) : null,
    },
    committee: committee.map((c) => ({ name: c.name, role: c.role })),
    entries: rows.map((e, i) => ({
      n: i + 1,
      at: iso(e.at),
      amount: e.amount,
      balance_after: e.balanceAfter,
      ...line(e),
    })),
    totals: {
      raised: m.raised,
      mpesa: m.mpesa,
      cash: m.cash,
      spent: m.spent,
      disposed: m.disposed,
      balance: m.balance,
      pledged: m.pledged,
      pledges_outstanding: m.outstanding,
    },
    // The ledger reconciles by construction: the balance is computed from the very entries listed, and the books balance.
    reconciles: booksBalance(state.ledger) && potBalance(state.ledger) === m.balance && m.balance >= 0,
    report: drive.status === 'closed' ? finalReport(state, drive, afterClose) : null,
  };
}

function finalReport(
  state: Awaited<ReturnType<typeof driveState>>,
  drive: DriveRow,
  afterClose: { n: number; total: number } | null,
) {
  const m = state.money;
  const closing = state.ledger.find((e) => e.kind === 'disposition');
  const unfulfilled = state.pledgeViews.filter((p) => p.remaining > 0);
  return {
    raised: m.raised,
    spent: m.spent,
    balance_disposed: m.disposed,
    disposition: closing?.disposition ?? 'returned',
    carried_to: closing?.carriedTo ?? null,
    pledged: m.pledged,
    pledges_unfulfilled: unfulfilled.length,
    pledges_unfulfilled_amount: unfulfilled.reduce((a, p) => a + p.remaining, 0),
    gifts_beyond_pledges: m.gifts,
    target: drive.target,
    received_after_close: { count: afterClose?.n ?? 0, amount: afterClose?.total ?? 0 },
  };
}

export async function ledgerCsvFor(ctx: DriveCtx, drive: DriveRow): Promise<string> {
  const view = await publicLedger(ctx, drive);
  const rows: CsvRow[] = view.entries.map((e) => ({
    n: e.n,
    date: nairobiDate(Date.parse(e.at)),
    type: e.type,
    amount: e.type === 'M-Pesa in' || e.type === 'Cash in' ? e.amount : -e.amount,
    balanceAfter: e.balance_after,
    from: e.from,
    to: e.to,
    note: e.note,
  }));
  return ledgerCsv(rows);
}
