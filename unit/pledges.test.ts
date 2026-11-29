import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allocate, type CountedPayment, type PledgeInput } from '../worker/domain/pledges';

const TODAY = '2026-12-01';

const pledgesArb = fc
  .array(
    fc.record({
      amount: fc.integer({ min: 1, max: 100_000 }),
      promiseDate: fc.constantFrom('2026-11-20', '2026-12-01', '2026-12-20'),
      status: fc.constantFrom<'active' | 'withdrawn'>('active', 'active', 'withdrawn'),
    }),
    { minLength: 0, maxLength: 12 },
  )
  .map((a): PledgeInput[] => a.map((p, i) => ({ id: `p${i}`, ...p })));

const paymentsArb = (n: number) =>
  fc.array(
    fc.record({
      pledgeId: fc.oneof(
        fc.constant(null),
        fc.integer({ min: 0, max: Math.max(0, n) + 1 }).map((i) => `p${i}`),
      ),
      amount: fc.integer({ min: 1, max: 150_000 }),
    }),
    { maxLength: 40 },
  );

describe('pledge fulfilment (properties)', () => {
  it('fulfilment is never negative and never more than the pledge', () => {
    fc.assert(
      fc.property(
        pledgesArb.chain((p) => paymentsArb(p.length).map((pay) => ({ p, pay }))),
        ({ p, pay }) => {
          for (const v of allocate(p, pay, TODAY).pledges) {
            expect(v.fulfilled).toBeGreaterThanOrEqual(0);
            expect(v.fulfilled).toBeLessThanOrEqual(v.amount);
            expect(v.remaining).toBeGreaterThanOrEqual(0);
            expect(v.remaining).toBeLessThanOrEqual(v.amount);
          }
        },
      ),
    );
  });

  it('every shilling paid is fulfilment or a gift: nothing is lost or invented', () => {
    fc.assert(
      fc.property(
        pledgesArb.chain((p) => paymentsArb(p.length).map((pay) => ({ p, pay }))),
        ({ p, pay }) => {
          const { pledges, totals } = allocate(p, pay, TODAY);
          expect(totals.fulfilled + totals.gifts).toBe(pay.reduce((a, x) => a + x.amount, 0));
          for (const v of pledges) expect(v.fulfilled + v.gift).toBe(v.paid);
        },
      ),
    );
  });

  it('paying a pledge twice is real money: the excess is a gift, the pledge stays fulfilled', () => {
    const pledge: PledgeInput = { id: 'p', amount: 1000, promiseDate: '2026-12-20', status: 'active' };
    const twice: CountedPayment[] = [
      { pledgeId: 'p', amount: 1000 },
      { pledgeId: 'p', amount: 1000 },
    ];
    const { pledges, totals } = allocate([pledge], twice, TODAY);
    expect(pledges[0]).toMatchObject({ paid: 2000, fulfilled: 1000, gift: 1000, remaining: 0, state: 'fulfilled' });
    expect(totals).toEqual({ pledged: 1000, fulfilled: 1000, outstanding: 0, gifts: 1000 });
  });

  it('outstanding is what active pledges still owe, and a withdrawn pledge owes nothing', () => {
    const ps: PledgeInput[] = [
      { id: 'a', amount: 2000, promiseDate: '2026-12-20', status: 'active' },
      { id: 'b', amount: 500, promiseDate: '2026-12-20', status: 'withdrawn' },
    ];
    const { pledges, totals } = allocate(
      ps,
      [
        { pledgeId: 'a', amount: 1000 },
        { pledgeId: 'b', amount: 200 },
      ],
      TODAY,
    );
    expect(pledges[0]).toMatchObject({ state: 'partly', remaining: 1000 });
    expect(pledges[1]).toMatchObject({ state: 'withdrawn', remaining: 0, fulfilled: 200 });
    expect(totals.pledged).toBe(2000);
    expect(totals.outstanding).toBe(1000);
  });

  it('a payment linked to an unknown pledge is a gift, not lost', () => {
    const { totals } = allocate(
      [],
      [
        { pledgeId: 'ghost', amount: 300 },
        { pledgeId: null, amount: 50 },
      ],
      TODAY,
    );
    expect(totals.gifts).toBe(350);
  });

  it('classifies timing by the promise date, in Nairobi days', () => {
    const base = { amount: 100, status: 'active' as const };
    const { pledges } = allocate(
      [
        { id: 'o', promiseDate: '2026-11-30', ...base },
        { id: 't', promiseDate: '2026-12-01', ...base },
        { id: 'u', promiseDate: '2026-12-02', ...base },
        { id: 'f', promiseDate: '2026-11-01', ...base },
      ],
      [{ pledgeId: 'f', amount: 100 }],
      TODAY,
    );
    expect(pledges.map((p) => p.timing)).toEqual(['overdue', 'due_today', 'upcoming', 'none']);
    expect(pledges.map((p) => p.state)).toEqual(['unpaid', 'unpaid', 'unpaid', 'fulfilled']);
  });
});
