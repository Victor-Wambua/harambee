/**
 * The ledger as pure functions. The database holds the entries (migrations/0001_init.sql) and refuses anything that
 * breaks these rules; the service reads the rows and uses these functions for every figure it shows.
 *
 * An entry is double entry: one debit account, one credit account, one positive integer amount. The drive's money is the
 * `pot` account: money in debits the pot, money out credits it. So an entry always balances, and
 *   raised  = verified M-Pesa in + approved cash in
 *   balance = raised - approved spending - what was disposed of at closing
 * and the balance is never negative.
 */
export type Account = 'pot' | 'in:mpesa' | 'in:cash' | 'out:payee' | 'out:balance';
export type EntryKind = 'mpesa_in' | 'cash_in' | 'spend' | 'disposition';

export interface LedgerEntry {
  id: number;
  kind: EntryKind;
  debit: Account;
  credit: Account;
  amount: number;
  at: number;
}

export const POSTINGS: Readonly<Record<EntryKind, { debit: Account; credit: Account }>> = {
  mpesa_in: { debit: 'pot', credit: 'in:mpesa' },
  cash_in: { debit: 'pot', credit: 'in:cash' },
  spend: { debit: 'out:payee', credit: 'pot' },
  disposition: { debit: 'out:balance', credit: 'pot' },
};

export interface Totals {
  mpesa: number;
  cash: number;
  raised: number;
  spent: number;
  disposed: number;
  balance: number;
}

/** The pot's balance: debits to the pot minus credits to it. */
export function potBalance(entries: readonly LedgerEntry[]): number {
  let b = 0;
  for (const e of entries) {
    if (e.debit === 'pot') b += e.amount;
    if (e.credit === 'pot') b -= e.amount;
  }
  return b;
}

export function totals(entries: readonly LedgerEntry[]): Totals {
  let mpesa = 0;
  let cash = 0;
  let spent = 0;
  let disposed = 0;
  for (const e of entries) {
    if (e.kind === 'mpesa_in') mpesa += e.amount;
    else if (e.kind === 'cash_in') cash += e.amount;
    else if (e.kind === 'spend') spent += e.amount;
    else disposed += e.amount;
  }
  const raised = mpesa + cash;
  return { mpesa, cash, raised, spent, disposed, balance: raised - spent - disposed };
}

/** Entries in posting order, each with the pot's balance after it. */
export function withRunningBalance<T extends LedgerEntry>(entries: readonly T[]): (T & { balanceAfter: number })[] {
  let b = 0;
  return entries.map((e) => {
    if (e.debit === 'pot') b += e.amount;
    if (e.credit === 'pot') b -= e.amount;
    return { ...e, balanceAfter: b };
  });
}

/** Every entry debits and credits the same amount by construction; this checks the books as a whole. */
export function booksBalance(entries: readonly LedgerEntry[]): boolean {
  let debits = 0;
  let credits = 0;
  for (const e of entries) {
    debits += e.amount;
    credits += e.amount;
  }
  const byAccount = new Map<string, number>();
  for (const e of entries) {
    byAccount.set(e.debit, (byAccount.get(e.debit) ?? 0) + e.amount);
    byAccount.set(e.credit, (byAccount.get(e.credit) ?? 0) - e.amount);
  }
  return debits === credits && [...byAccount.values()].reduce((a, n) => a + n, 0) === 0;
}

/** Whether `amount` could be spent now. The same rule the database enforces with the `insufficient_balance` trigger. */
export function canSpend(balance: number, amount: number): boolean {
  return Number.isSafeInteger(amount) && amount >= 1 && amount <= balance;
}

/** Whole days from `today` to `deadline` (both YYYY-MM-DD, Nairobi dates). Negative once the deadline has passed. */
export function daysLeft(deadline: string, today: string): number {
  return Math.round((Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** Whole per cent of the target raised, 0 to 100 for the bar (the real figure can be higher). */
export function barPercent(raised: number, target: number): number {
  if (target <= 0) return 0;
  return Math.min(100, Math.floor((Math.max(0, raised) * 100) / target));
}
