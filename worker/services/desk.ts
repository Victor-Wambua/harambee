/**
 * The committee's desk: everything a member of one drive needs on one screen. Only committee members get this, so it
 * may show what the public must not: who has paid and who has not, masked numbers, and what is waiting for approval.
 */
import { mayDecide } from '../domain/approval';
import { attentionReasons, parseFlags } from '../domain/payment-state';
import { kesText } from '../../shared/money';
import { nairobiDate } from '../../shared/time';
import type { Seat } from '../types';
import type { ContributionRow } from './contributions';
import type { CashRow, ClosureRow, SpendRow } from './decisions';
import { intake, type DriveCtx } from './drives';
import { committeeOf, driveState } from './state';

const iso = (ms: number) => new Date(ms).toISOString();

/** Overdue first, then due today, then upcoming, then partly paid, fulfilled and withdrawn last. */
function order(state: string, timing: string): number {
  if (state === 'withdrawn') return 9;
  if (state === 'fulfilled') return 8;
  const t = timing === 'overdue' ? 0 : timing === 'due_today' ? 1 : 2;
  return state === 'partly' ? t + 3 : t;
}

export async function deskView(ctx: DriveCtx, seat: Seat) {
  const { db } = ctx;
  const { member, drive } = seat;
  const now = ctx.now();
  const [state, committee] = await Promise.all([driveState(db, drive, now), committeeOf(db, drive.id)]);
  const nameOf = new Map(committee.map((c) => [c.member_id, c.name]));
  const me = { id: member.id, role: member.role };
  const m = state.money;

  const cash = (
    await db
      .prepare('SELECT * FROM cash_entries WHERE drive_id = ? ORDER BY created_at DESC, id LIMIT 60')
      .bind(drive.id)
      .all<CashRow>()
  ).results.map((c) => ({
    id: c.id,
    amount: c.amount,
    given_by: c.given_by,
    show_name: c.show_name === 1,
    note: c.note,
    status: c.status,
    recorded_by: nameOf.get(c.recorded_by) ?? '',
    counted_by: nameOf.get(c.counted_by) ?? '',
    pledge_id: c.pledge_id,
    from_review: c.source_contribution_id !== null,
    at: iso(c.created_at),
    can_decide:
      drive.status === 'open' &&
      mayDecide({ type: 'cash', authorId: c.recorded_by, counterId: c.counted_by, status: c.status }, me).ok,
  }));
  const spends = (
    await db
      .prepare('SELECT * FROM disbursements WHERE drive_id = ? ORDER BY created_at DESC, id LIMIT 60')
      .bind(drive.id)
      .all<SpendRow>()
  ).results.map((d) => ({
    id: d.id,
    amount: d.amount,
    payee: d.payee,
    purpose: d.purpose,
    evidence_ref: d.evidence_ref,
    status: d.status,
    proposed_by: nameOf.get(d.proposed_by) ?? '',
    at: iso(d.created_at),
    can_decide:
      drive.status === 'open' && mayDecide({ type: 'disbursement', authorId: d.proposed_by, status: d.status }, me).ok,
  }));
  const closureRow = await db
    .prepare(
      `SELECT * FROM closures WHERE drive_id = ? AND status IN ('proposed', 'approved') ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(drive.id)
    .first<ClosureRow>();
  const closure = closureRow
    ? {
        id: closureRow.id,
        disposition: closureRow.disposition,
        carried_to: closureRow.carried_to,
        status: closureRow.status,
        proposed_by: nameOf.get(closureRow.proposed_by) ?? '',
        can_decide:
          drive.status === 'open' &&
          mayDecide({ type: 'closure', authorId: closureRow.proposed_by, status: closureRow.status }, me).ok,
      }
    : null;

  const pledges = state.pledges
    .map((p, i) => ({ p, v: state.pledgeViews[i]! }))
    .map(({ p, v }) => ({
      id: p.id,
      who: p.name ?? p.phone_masked ?? 'Withdrawn pledge',
      masked: p.phone_masked,
      shown_publicly: p.show_name === 1,
      promise_date: p.promise_date,
      amount: v.amount,
      paid: v.paid,
      fulfilled: v.fulfilled,
      remaining: v.remaining,
      state: v.state,
      timing: v.timing,
    }))
    .sort(
      (a, b) => order(a.state, a.timing) - order(b.state, b.timing) || a.promise_date.localeCompare(b.promise_date),
    );

  const open = await db
    .prepare(
      `SELECT * FROM contributions WHERE drive_id = ? AND resolution IS NULL
         AND (status = 'needs_review' OR (status = 'succeeded' AND counted = 0) OR status IN ('requesting', 'pending'))
       ORDER BY created_at DESC LIMIT 40`,
    )
    .bind(drive.id)
    .all<ContributionRow>();
  const attention = open.results
    .map((c) => ({
      c,
      reasons: attentionReasons(
        {
          status: c.status,
          counted: c.counted === 1,
          flags: parseFlags(c.flags),
          resolved: c.resolution !== null,
          created_at: c.created_at,
          expires_at: c.expires_at,
        },
        now,
      ),
    }))
    .filter((x) => x.reasons.length > 0)
    .map(({ c, reasons }) => ({
      id: c.id,
      amount: c.amount,
      masked: c.phone_masked,
      reasons,
      mpesa_receipt: c.mpesa_receipt,
      at: iso(c.created_at),
      can_resolve:
        member.role === 'treasurer' &&
        c.resolution === null &&
        (c.status === 'needs_review' || (c.status === 'succeeded' && c.counted === 0)),
      kind: c.status === 'needs_review' ? ('review' as const) : ('after_close' as const),
    }));

  const waiting =
    cash.filter((c) => c.status === 'proposed' && c.can_decide).length +
    spends.filter((s) => s.status === 'proposed' && s.can_decide).length +
    (closure && closure.status === 'proposed' && closure.can_decide ? 1 : 0);

  return {
    me: { member_id: member.id, role: member.role, name: nameOf.get(member.id) ?? '' },
    drive: {
      id: drive.id,
      title: drive.title,
      status: drive.status,
      held: drive.held === 1,
      target: drive.target,
      deadline: drive.deadline,
      days_left: m.daysLeft,
      payout: { kind: drive.payout_kind, label: drive.payout_label },
    },
    committee: committee.map((c) => ({ member_id: c.member_id, name: c.name, role: c.role })),
    money: {
      raised: m.raised,
      mpesa: m.mpesa,
      cash: m.cash,
      spent: m.spent,
      balance: m.balance,
      pledged: m.pledged,
      outstanding: m.outstanding,
      gifts: m.gifts,
    },
    pledges,
    cash,
    spends,
    closure,
    attention,
    waiting_for_me: waiting,
    accepts: intake(drive, m.daysLeft),
    today: nairobiDate(now),
  };
}

/** A draft reminder for the treasurer to copy into their own message. Nothing is sent from here. */
export function reminderText(opts: {
  name: string | null;
  title: string;
  remaining: number;
  promiseDate: string;
  url: string;
}): string {
  const hello = opts.name ? `Hello ${opts.name},` : 'Hello,';
  return `${hello} a gentle reminder about your pledge to "${opts.title}": ${kesText(opts.remaining)} is still to come, promised by ${opts.promiseDate}. If you have already paid, thank you. You can pay here: ${opts.url}`;
}
