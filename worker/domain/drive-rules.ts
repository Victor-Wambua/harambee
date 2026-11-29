/** Validation of what people type, as pure functions that return the first problem per field in plain words. */
import { checkWholeKes } from '../../shared/money';
import { isValidDate } from '../../shared/time';

export interface FieldProblem {
  field: string;
  message: string;
}

export const OCCASIONS = ['school_fees', 'wedding', 'funeral', 'medical', 'other'] as const;
export type Occasion = (typeof OCCASIONS)[number];

export const LIMITS = {
  title: 60,
  purpose: 600,
  name: 40,
  payoutLabel: 40,
  payee: 60,
  spendPurpose: 120,
  evidence: 60,
  note: 120,
  targetMin: 100,
  targetMax: 10_000_000,
  pledgeMax: 1_000_000,
  cashMax: 10_000_000,
  spendMax: 10_000_000,
} as const;

/** Trims, collapses whitespace and drops control characters. Output encoding is the second line of defence. */
export function cleanText(input: unknown): string {
  if (typeof input !== 'string') return '';
  return (
    input
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

const PAYOUT = /^[\p{L}\p{N} ()#.,'-]+$/u;

export interface DriveInput {
  title: string;
  purpose: string;
  occasion: Occasion;
  target: number;
  deadline: string;
  payoutKind: 'till' | 'number';
  payoutLabel: string;
}

function bad(field: string, message: string): { ok: false; problem: FieldProblem } {
  return { ok: false, problem: { field, message } };
}

function addYear(today: string): string {
  return new Date(Date.parse(`${today}T00:00:00Z`) + 366 * 86_400_000).toISOString().slice(0, 10);
}

export function targetMessage(reason: 'empty' | 'not_whole' | 'too_small' | 'too_large'): string {
  switch (reason) {
    case 'empty':
      return 'Enter the target in whole shillings.';
    case 'not_whole':
      return 'Use whole shillings, digits only. No cents or commas.';
    case 'too_small':
      return `The target must be at least KES ${LIMITS.targetMin}.`;
    case 'too_large':
      return `The target cannot be more than KES ${LIMITS.targetMax.toLocaleString('en-KE')}.`;
  }
}

export function validateDrive(
  raw: Record<string, unknown>,
  today: string,
): { ok: true; value: DriveInput } | { ok: false; problem: FieldProblem } {
  const title = cleanText(raw.title);
  if (title.length < 3 || title.length > LIMITS.title)
    return bad('title', `Give the drive a title of 3 to ${LIMITS.title} characters.`);
  const purpose = cleanText(raw.purpose);
  if (purpose.length < 10 || purpose.length > LIMITS.purpose)
    return bad('purpose', `Say what the money is for, in 10 to ${LIMITS.purpose} characters.`);
  const occasion = raw.occasion;
  if (typeof occasion !== 'string' || !(OCCASIONS as readonly string[]).includes(occasion))
    return bad('occasion', 'Choose the kind of drive.');
  const t = checkWholeKes(raw.target, LIMITS.targetMin, LIMITS.targetMax);
  if (!t.ok) return bad('target', targetMessage(t.reason));
  const deadline = typeof raw.deadline === 'string' ? raw.deadline : '';
  if (!isValidDate(deadline)) return bad('deadline', 'Choose a deadline date.');
  if (deadline < today) return bad('deadline', 'The deadline cannot be in the past.');
  if (deadline > addYear(today)) return bad('deadline', 'Choose a deadline within a year.');
  const payoutKind = raw.payoutKind;
  if (payoutKind !== 'till' && payoutKind !== 'number') return bad('payoutKind', 'Choose till or phone number.');
  const payoutLabel = cleanText(raw.payoutLabel);
  if (payoutLabel.length < 2 || payoutLabel.length > LIMITS.payoutLabel || !PAYOUT.test(payoutLabel))
    return bad('payoutLabel', `Say where the money goes, in 2 to ${LIMITS.payoutLabel} letters and digits.`);
  return {
    ok: true,
    value: { title, purpose, occasion: occasion as Occasion, target: t.amount, deadline, payoutKind, payoutLabel },
  };
}

/** A person's name to show publicly, optional. Returns null for "no name". */
export function cleanName(input: unknown): string | null {
  const s = cleanText(input);
  return s === '' ? null : s.slice(0, LIMITS.name);
}

/** Whether a pledge promise date is acceptable: today or later, and no later than the drive's deadline. */
export function promiseDateProblem(date: unknown, today: string, deadline: string): string | null {
  if (typeof date !== 'string' || !isValidDate(date)) return 'Choose the date you promise to pay by.';
  if (date < today) return 'The date cannot be in the past.';
  if (date > deadline) return 'Choose a date on or before the drive deadline.';
  return null;
}
