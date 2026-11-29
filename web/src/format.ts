import { formatKes } from '../../shared/money';

/** "KES 1,250". */
export const kes = (n: number): string => `KES ${formatKes(n)}`;

const opts = { timeZone: 'Africa/Nairobi', hour12: false } as const;
const stamp = new Intl.DateTimeFormat('en-KE', {
  ...opts,
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const stampYear = new Intl.DateTimeFormat('en-KE', {
  ...opts,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const dayLong = new Intl.DateTimeFormat('en-KE', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const dayShort = new Intl.DateTimeFormat('en-KE', { timeZone: 'UTC', day: 'numeric', month: 'short' });

/** "28 Nov, 12:05" in Nairobi time. */
export const when = (iso: string): string => stamp.format(new Date(iso));
/** "28 Nov 2026, 12:05 (Nairobi time)" for anything a person might keep. */
export const whenYear = (iso: string): string => `${stampYear.format(new Date(iso))} (Nairobi time)`;
/** "Sat, 28 Nov 2026" for a YYYY-MM-DD day. */
export const dayLabel = (day: string): string => dayLong.format(new Date(`${day}T00:00:00Z`));
/** "28 Nov" for a YYYY-MM-DD day. */
export const dayShortLabel = (day: string): string => dayShort.format(new Date(`${day}T00:00:00Z`));

/** "1:30" from seconds. */
export function mmss(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Today in Nairobi as YYYY-MM-DD, for the minimum of a date field. */
export const todayNairobi = (): string => new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
