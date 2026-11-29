/**
 * A pledge is a promise, not money. How much of it has been kept is never stored: it is worked out here from the
 * payments linked to it, so it cannot disagree with the ledger and cannot be double counted when payments race.
 *
 * Rules (each is a property test in unit/pledges.test.ts):
 *   - fulfilled is never more than the pledge, and never negative;
 *   - what is paid beyond the pledge is a gift: fulfilled + gift = paid, always;
 *   - payments with no pledge are gifts;
 *   - nothing is lost or invented: every shilling paid is either fulfilment or a gift.
 */
export interface PledgeInput {
  id: string;
  amount: number;
  promiseDate: string;
  status: 'active' | 'withdrawn';
}

/** A payment that counts: a verified M-Pesa payment that reached the ledger, or approved cash. */
export interface CountedPayment {
  pledgeId: string | null;
  amount: number;
}

export type PledgeState = 'unpaid' | 'partly' | 'fulfilled' | 'withdrawn';
export type PledgeTiming = 'none' | 'upcoming' | 'due_today' | 'overdue';

export interface PledgeView {
  id: string;
  amount: number;
  paid: number;
  fulfilled: number;
  gift: number;
  /** What is still promised and not yet paid. Zero for a withdrawn pledge. */
  remaining: number;
  state: PledgeState;
  timing: PledgeTiming;
}

export interface PledgeTotals {
  pledged: number;
  fulfilled: number;
  outstanding: number;
  /** Money received beyond pledges, plus payments that were never linked to one. */
  gifts: number;
}

export function allocate(
  pledges: readonly PledgeInput[],
  payments: readonly CountedPayment[],
  today: string,
): { pledges: PledgeView[]; totals: PledgeTotals } {
  const known = new Set(pledges.map((p) => p.id));
  const paidBy = new Map<string, number>();
  let unlinked = 0;
  for (const p of payments) {
    if (p.pledgeId !== null && known.has(p.pledgeId)) paidBy.set(p.pledgeId, (paidBy.get(p.pledgeId) ?? 0) + p.amount);
    else unlinked += p.amount;
  }
  const totals: PledgeTotals = { pledged: 0, fulfilled: 0, outstanding: 0, gifts: unlinked };
  const views = pledges.map((pl): PledgeView => {
    const paid = paidBy.get(pl.id) ?? 0;
    const fulfilled = Math.min(pl.amount, paid);
    const active = pl.status === 'active';
    const remaining = active ? pl.amount - fulfilled : 0;
    const state: PledgeState = !active
      ? 'withdrawn'
      : fulfilled >= pl.amount
        ? 'fulfilled'
        : fulfilled > 0
          ? 'partly'
          : 'unpaid';
    const timing: PledgeTiming =
      remaining === 0
        ? 'none'
        : pl.promiseDate < today
          ? 'overdue'
          : pl.promiseDate === today
            ? 'due_today'
            : 'upcoming';
    if (active) totals.pledged += pl.amount;
    totals.fulfilled += fulfilled;
    totals.outstanding += remaining;
    totals.gifts += paid - fulfilled;
    return { id: pl.id, amount: pl.amount, paid, fulfilled, gift: paid - fulfilled, remaining, state, timing };
  });
  return { pledges: views, totals };
}
