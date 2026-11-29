import { describe, expect, it } from 'vitest';
import { LIMITS } from '../worker/lib/ratelimit';
import { harness, makeDrive, newPhone, pay, pledge } from './helpers';

describe('rate limits', () => {
  it('limits payment requests to one number, whichever address or drive they come from, and the window slides', async () => {
    const h = harness();
    const a = await makeDrive(h);
    const b = await makeDrive(h);
    const phone = newPhone();
    const results: number[] = [];
    for (let i = 0; i < LIMITS.paymentsPerPhone.max + 1; i++) {
      // Each attempt settles first, so the one-open-prompt guard does not get in the way.
      const r = await pay(h.client(`203.0.113.${i + 1}`), i % 2 ? a.id : b.id, {
        phone,
        scenario: 'insufficient_funds',
      });
      results.push(r.status);
      h.advance(20_000);
      await h.client().get(`/api/pub/contributions/${r.body.data?.id ?? 'con_000000000000000000000000'}`);
    }
    expect(results.slice(0, 5)).toEqual([201, 201, 201, 201, 201]);
    expect(results[5]).toBe(429);
    h.advance(LIMITS.paymentsPerPhone.windowMs + 1000);
    expect((await pay(h.client('203.0.113.99'), a.id, { phone, scenario: 'insufficient_funds' })).status).toBe(201);
  });

  it('limits attempts on one drive however many numbers and addresses try it', async () => {
    const h = harness();
    const d = await makeDrive(h);
    let last = 0;
    for (let i = 0; i < LIMITS.paymentsPerDrive.max + 1; i++)
      last = (await pay(h.client(`198.18.${Math.floor(i / 200)}.${(i % 200) + 1}`), d.id)).status;
    expect(last).toBe(429);
  });

  it('limits one address, however many drives and numbers it tries', async () => {
    const h = harness();
    const drives = await Promise.all([makeDrive(h), makeDrive(h), makeDrive(h)]);
    const c = h.client('192.0.2.200');
    let last = 0;
    for (let i = 0; i < LIMITS.paymentsPerAddress.max + 1; i++) last = (await pay(c, drives[i % 3]!.id)).status;
    expect(last).toBe(429);
  });

  it('limits pledges from one address and on one drive', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const c = h.client('192.0.2.201');
    let last = 0;
    for (let i = 0; i < LIMITS.pledgesPerAddress.max + 1; i++) last = (await pledge(c, d.id)).status;
    expect(last).toBe(429);
    const e = await makeDrive(h);
    let lastDrive = 0;
    for (let i = 0; i < LIMITS.pledgesPerDrive.max + 1; i++)
      lastDrive = (await pledge(h.client(`10.9.${Math.floor(i / 200)}.${(i % 200) + 1}`), e.id)).status;
    expect(lastDrive).toBe(429);
  });
});
