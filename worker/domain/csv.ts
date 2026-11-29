/**
 * CSV export of the public ledger. Two things matter: a spreadsheet must never run a contributor's name or a payee as a
 * formula (CSV injection), and nothing private may be in the file (no phone digits: contributors appear as a short code,
 * and by name only if they chose to show it).
 */
export function escapeCell(value: string | number): string {
  // A number is written as a number: a negative amount must stay -200, not become the text '-200.
  if (typeof value === 'number') return String(value);
  let s = value.replace(/[\r\n]+/g, ' ');
  // A cell that starts with one of these is read as a formula by Excel, Sheets and LibreOffice.
  if (/^[=+\-@\t]/.test(s)) s = `'${s}`;
  return /[",]/.test(s) || s.startsWith("'") ? `"${s.replace(/"/g, '""')}"` : s;
}

export interface CsvRow {
  n: number;
  date: string;
  type: string;
  amount: number;
  balanceAfter: number;
  from: string;
  to: string;
  note: string;
}

export const CSV_HEADER = [
  'n',
  'date_nairobi',
  'type',
  'amount_kes',
  'balance_after_kes',
  'from',
  'to',
  'note',
] as const;

/** Money in is positive, money out is negative, so a column sum is the balance. */
export function ledgerCsv(rows: readonly CsvRow[]): string {
  const lines = [CSV_HEADER.join(',')];
  for (const r of rows) {
    lines.push(
      [r.n, r.date, r.type, r.amount, r.balanceAfter, r.from, r.to, r.note].map((c) => escapeCell(c)).join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}
