import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CSV_HEADER, escapeCell, ledgerCsv } from '../worker/domain/csv';

describe('CSV export', () => {
  it('neutralises formulas in every text cell (property)', () => {
    fc.assert(
      fc.property(fc.constantFrom('=', '+', '-', '@', '\t'), fc.string({ maxLength: 30 }), (lead, rest) => {
        const out = escapeCell(`${lead}${rest}`);
        expect((out.startsWith('"') ? out.slice(1) : out).startsWith("'")).toBe(true);
      }),
    );
    expect(escapeCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
  });

  it('writes negative amounts as numbers, not as text (regression: money out must stay -200)', () => {
    expect(escapeCell(-200)).toBe('-200');
    fc.assert(
      fc.property(fc.integer({ min: -10_000_000, max: 10_000_000 }), (n) => {
        expect(escapeCell(n)).toBe(String(n));
      }),
    );
    expect(escapeCell('-200')).toBe(`"'-200"`);
  });

  it('quotes commas and quotes and flattens newlines so a row stays one line', () => {
    expect(escapeCell('a,b')).toBe('"a,b"');
    expect(escapeCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCell('line1\r\nline2')).toBe('line1 line2');
    expect(escapeCell(1250)).toBe('1250');
    expect(escapeCell('plain')).toBe('plain');
  });

  it('writes a header and one line per entry, money in positive and out negative', () => {
    const csv = ledgerCsv([
      {
        n: 1,
        date: '2026-12-01',
        type: 'M-Pesa',
        amount: 1000,
        balanceAfter: 1000,
        from: 'Anonymous C-1AB2C',
        to: 'Pot',
        note: '',
      },
      {
        n: 2,
        date: '2026-12-02',
        type: 'Spent',
        amount: -400,
        balanceAfter: 600,
        from: 'Pot',
        to: 'School bursar',
        note: 'Fees, term 1',
      },
    ]);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe(CSV_HEADER.join(','));
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('"Fees, term 1"');
    expect(csv.endsWith('\r\n')).toBe(true);
  });
});
