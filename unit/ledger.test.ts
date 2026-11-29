import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  POSTINGS,
  barPercent,
  booksBalance,
  canSpend,
  daysLeft,
  potBalance,
  totals,
  withRunningBalance,
  type EntryKind,
  type LedgerEntry,
} from '../worker/domain/ledger';

const entry = (id: number, kind: EntryKind, amount: number): LedgerEntry => ({
  id,
  kind,
  debit: POSTINGS[kind].debit,
  credit: POSTINGS[kind].credit,
  amount,
  at: id,
});

/** Builds a history in which nothing is spent that the pot does not hold (what the database allows). */
const history = fc
  .array(
    fc.record({
      kind: fc.constantFrom<EntryKind>('mpesa_in', 'cash_in', 'spend'),
      amount: fc.integer({ min: 1, max: 50_000 }),
    }),
    { maxLength: 60 },
  )
  .map((ops) => {
    const out: LedgerEntry[] = [];
    let bal = 0;
    for (const op of ops) {
      if (op.kind === 'spend' && !canSpend(bal, op.amount)) continue;
      out.push(entry(out.length + 1, op.kind, op.amount));
      bal += op.kind === 'spend' ? -op.amount : op.amount;
    }
    return out;
  });

describe('ledger totals (properties)', () => {
  it('raised is M-Pesa in plus cash in, and balance is raised minus spent minus disposed', () => {
    fc.assert(
      fc.property(history, (h) => {
        const t = totals(h);
        expect(t.raised).toBe(t.mpesa + t.cash);
        expect(t.balance).toBe(t.raised - t.spent - t.disposed);
      }),
    );
  });

  it('the balance equals the pot account, and is never negative at any point', () => {
    fc.assert(
      fc.property(history, (h) => {
        expect(totals(h).balance).toBe(potBalance(h));
        for (const e of withRunningBalance(h)) expect(e.balanceAfter).toBeGreaterThanOrEqual(0);
      }),
    );
  });

  it('the running balance ends at the balance, and every step moves it by the entry amount', () => {
    fc.assert(
      fc.property(history, (h) => {
        const run = withRunningBalance(h);
        expect(run.at(-1)?.balanceAfter ?? 0).toBe(totals(h).balance);
        let prev = 0;
        for (const e of run) {
          expect(Math.abs(e.balanceAfter - prev)).toBe(e.amount);
          prev = e.balanceAfter;
        }
      }),
    );
  });

  it('the books always balance: debits equal credits', () => {
    fc.assert(
      fc.property(history, (h) => {
        expect(booksBalance(h)).toBe(true);
      }),
    );
  });

  it('a spend larger than the balance is refused', () => {
    expect(canSpend(100, 100)).toBe(true);
    expect(canSpend(100, 101)).toBe(false);
    expect(canSpend(100, 0)).toBe(false);
    expect(canSpend(100, -5)).toBe(false);
    expect(canSpend(100, 1.5)).toBe(false);
    expect(canSpend(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 2)).toBe(false);
  });

  it('a disposition leaves nothing in the pot', () => {
    const h = [entry(1, 'cash_in', 700), entry(2, 'spend', 200)];
    const closed = [...h, entry(3, 'disposition', potBalance(h))];
    expect(potBalance(closed)).toBe(0);
    expect(totals(closed).disposed).toBe(500);
  });
});

describe('dates and progress', () => {
  it('counts whole days to the deadline, negative after it', () => {
    expect(daysLeft('2026-12-10', '2026-12-01')).toBe(9);
    expect(daysLeft('2026-12-01', '2026-12-01')).toBe(0);
    expect(daysLeft('2026-12-01', '2026-12-04')).toBe(-3);
  });

  it('the bar is 0 to 100 whatever was raised', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1000, max: 20_000_000 }),
        fc.integer({ min: 1, max: 10_000_000 }),
        (raised, target) => {
          const p = barPercent(raised, target);
          expect(p).toBeGreaterThanOrEqual(0);
          expect(p).toBeLessThanOrEqual(100);
          expect(Number.isInteger(p)).toBe(true);
        },
      ),
    );
    expect(barPercent(50, 200)).toBe(25);
    expect(barPercent(500, 200)).toBe(100);
    expect(barPercent(5, 0)).toBe(0);
  });
});
