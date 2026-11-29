import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { cleanName, cleanText, promiseDateProblem, targetMessage, validateDrive } from '../worker/domain/drive-rules';
import { HOLD_THRESHOLD, shouldHold } from '../worker/domain/report-hold';

const TODAY = '2026-12-01';
const good = {
  title: 'Bursary fund',
  purpose: 'Fees for three Form One students.',
  occasion: 'school_fees',
  target: 150000,
  deadline: '2026-12-20',
  payoutKind: 'till',
  payoutLabel: 'Till 123456 (demo)',
};

describe('drive validation', () => {
  it('accepts a good drive and cleans the text', () => {
    expect(validateDrive({ ...good, title: '  Bursary   fund  ' }, TODAY)).toMatchObject({
      ok: true,
      value: { title: 'Bursary fund', target: 150000 },
    });
  });

  it.each([
    [{ title: 'ab' }, 'title'],
    [{ title: 'x'.repeat(61) }, 'title'],
    [{ purpose: 'short' }, 'purpose'],
    [{ occasion: 'party' }, 'occasion'],
    [{ target: 99 }, 'target'],
    [{ target: '1,000' }, 'target'],
    [{ target: 20_000_000 }, 'target'],
    [{ target: 1500.5 }, 'target'],
    [{ deadline: 'tomorrow' }, 'deadline'],
    [{ deadline: '2026-11-30' }, 'deadline'],
    [{ deadline: '2028-01-01' }, 'deadline'],
    [{ payoutKind: 'bank' }, 'payoutKind'],
    [{ payoutLabel: '<b>x</b>' }, 'payoutLabel'],
    [{ payoutLabel: 'x' }, 'payoutLabel'],
  ])('refuses %j at %s', (over, field) => {
    expect(validateDrive({ ...good, ...over }, TODAY)).toMatchObject({ ok: false, problem: { field } });
  });

  it('a title longer than 60 characters is always refused, one of 60 or fewer is kept (property)', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 3, maxLength: 90 }), (t) => {
        const clean = cleanText(t);
        const r = validateDrive({ ...good, title: t }, TODAY);
        if (clean.length >= 3 && clean.length <= 60) expect(r.ok).toBe(true);
        else expect(r).toMatchObject({ ok: false, problem: { field: 'title' } });
      }),
    );
  });

  it('messages are plain and have no exclamation marks', () => {
    for (const reason of ['empty', 'not_whole', 'too_small', 'too_large'] as const)
      expect(targetMessage(reason)).not.toMatch(/!/);
  });
});

describe('text and dates', () => {
  it('cleans control characters and whitespace, and refuses non-text', () => {
    expect(cleanText('a\u0000b\n\tc   d')).toBe('a b c d');
    expect(cleanText(42)).toBe('');
    expect(cleanName('   ')).toBeNull();
    expect(cleanName(' Wanjiru ')).toBe('Wanjiru');
    expect(cleanName('x'.repeat(80))).toHaveLength(40);
  });

  it('a promise date is today or later and no later than the deadline', () => {
    expect(promiseDateProblem('2026-12-05', TODAY, '2026-12-20')).toBeNull();
    expect(promiseDateProblem('2026-12-01', TODAY, '2026-12-20')).toBeNull();
    expect(promiseDateProblem('2026-11-30', TODAY, '2026-12-20')).toMatch(/past/);
    expect(promiseDateProblem('2026-12-21', TODAY, '2026-12-20')).toMatch(/deadline/);
    expect(promiseDateProblem('soon', TODAY, '2026-12-20')).toMatch(/Choose/);
    expect(promiseDateProblem(undefined, TODAY, '2026-12-20')).toMatch(/Choose/);
  });

  it('a report hold needs several different people', () => {
    expect(shouldHold(HOLD_THRESHOLD - 1)).toBe(false);
    expect(shouldHold(HOLD_THRESHOLD)).toBe(true);
  });
});
