import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import type { GatewayClient } from '../worker/gateway/types';
import { giveUpAfterMs, resendBackoffMs } from '../worker/services/contributions';
import { loadConfig } from '../worker/env';
import { SETTLE_MS, harness, ledgerOf, makeDrive, pay, poll, type Fault } from './helpers';

async function setup() {
  const h = harness({ faults: true });
  const d = await makeDrive(h);
  return { h, d, buyer: h.client('198.51.100.20') };
}

const row = (id: string) =>
  env.DB.prepare('SELECT status, send_failures, reason, flags FROM contributions WHERE id = ?').bind(id).first<any>();

describe('the gateway cannot be reached when the contributor taps Pay', () => {
  it.each<Fault>(['network', 'timeout', 'html404', 'html502', 'http503'])(
    'on %s the payment is stored, the contributor sees "no answer yet", and the re-send is the same request',
    async (fault) => {
      const { h, buyer, d } = await setup();
      h.net.fault = fault;
      const r = await pay(buyer, d.id);
      expect(r.status).toBe(201); // the payment is stored before the gateway is called
      const id = r.body.data.id as string;
      expect(r.body.data.stage).toBe('no_answer');
      expect(h.stub.pushes()).toBe(0);
      expect((await ledgerOf(h, d.id)).totals.raised).toBe(0);
      h.net.fault = 'none';
      h.advance(2500); // past the first back-off
      expect((await poll(buyer, id)).stage).toBe('pending');
      expect(h.stub.pushes()).toBe(1);
      expect(new Set(h.net.state.createKeys).size).toBe(1); // every send used the same Idempotency-Key
      h.advance(SETTLE_MS);
      expect((await poll(buyer, id)).stage).toBe('paid');
    },
  );

  it('never sends a second prompt when the answer to the first was lost', async () => {
    const { h, buyer, d } = await setup();
    h.net.fault = 'lost_after_create';
    const id = (await pay(buyer, d.id)).body.data.id as string;
    expect(h.stub.pushes()).toBe(1); // the gateway made the payment; we never saw the answer
    h.net.fault = 'none';
    h.advance(2500);
    expect((await poll(buyer, id)).stage).toBe('pending');
    expect(h.stub.pushes()).toBe(1);
    expect(h.net.state.createCalls).toBe(2);
    expect(new Set(h.net.state.createKeys).size).toBe(1);
  });

  it('waits between re-sends: 2 s, 4 s, 8 s, then every 15 s', async () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(resendBackoffMs)).toEqual([0, 2000, 4000, 8000, 15000, 15000, 15000]);
    const { h, buyer, d } = await setup();
    h.net.fault = 'network';
    const id = (await pay(buyer, d.id)).body.data.id as string;
    const before = h.net.state.createCalls;
    h.advance(1500);
    await poll(buyer, id);
    expect(h.net.state.createCalls).toBe(before); // inside the 2 s back-off: no call
    h.advance(1000);
    await poll(buyer, id);
    expect(h.net.state.createCalls).toBe(before + 1);
    h.advance(3000);
    await poll(buyer, id);
    expect(h.net.state.createCalls).toBe(before + 1); // the next wait is 4 s
  });

  it('"Retry now" skips the wait but is still the same request', async () => {
    const { h, buyer, d } = await setup();
    h.net.fault = 'network';
    const id = (await pay(buyer, d.id)).body.data.id as string;
    await poll(buyer, id);
    h.net.fault = 'none';
    h.advance(1000);
    expect((await buyer.post(`/api/pub/contributions/${id}/resend`)).body.data.stage).toBe('pending');
    expect(new Set(h.net.state.createKeys).size).toBe(1);
    expect(h.stub.pushes()).toBe(1);
  });

  it('after the window it needs a person: never "failed", never in the ledger, and nothing is sent again', async () => {
    const { h, d, buyer } = await setup();
    h.net.fault = 'network';
    const id = (await pay(buyer, d.id)).body.data.id as string;
    h.advance(giveUpAfterMs(loadConfig(h.env)) + 1000);
    const v = await poll(buyer, id);
    expect(v.stage).toBe('needs_review');
    expect(v.reason).toBe('gateway_unreachable');
    const calls = h.net.state.createCalls;
    h.net.fault = 'none';
    for (let i = 0; i < 5; i++) {
      h.advance(20_000);
      await poll(buyer, id);
    }
    expect(h.net.state.createCalls).toBe(calls); // not re-sent after giving up
    expect(h.stub.pushes()).toBe(0);
    expect((await row(id)).status).toBe('needs_review');
    expect((await ledgerOf(h, d.id)).totals.raised).toBe(0);
    const desk = (await (await (await import('./helpers')).signedIn(h, d.users.treasurer)).get(`/api/d/${d.id}/desk`))
      .body.data;
    expect(desk.attention.map((a: any) => a.id)).toContain(id);
    expect(desk.attention.find((a: any) => a.id === id).reasons).toContain('gateway_unreachable');
  });

  it('a rate limit on a re-send says nothing about the first request and is not a failure', async () => {
    const h0 = harness();
    let creates = 0;
    const limited: GatewayClient = {
      ...h0.stub.client,
      createPayment: async () =>
        ++creates === 1
          ? { kind: 'unavailable', reason: 'network' }
          : { kind: 'rate_limited', retryAfterSeconds: 30, message: 'slow down' },
    };
    const h = harness({ gateway: limited });
    const d = await makeDrive(h);
    const buyer = h.client('198.51.100.23');
    const id = (await pay(buyer, d.id)).body.data.id as string;
    h.advance(2500);
    expect((await poll(buyer, id)).stage).toBe('no_answer');
    expect((await row(id)).status).toBe('requesting');
  });

  it('a gateway that refuses the request fails the payment with a reason', async () => {
    const h0 = harness();
    const refusing: GatewayClient = {
      ...h0.stub.client,
      createPayment: async () => ({
        kind: 'rejected',
        httpStatus: 422,
        code: 'amount_exceeds_key_cap',
        message: 'Too much.',
      }),
    };
    const h = harness({ gateway: refusing });
    const d = await makeDrive(h);
    const r = await pay(h.client('198.51.100.24'), d.id);
    expect(r.body.data.stage).toBe('failed');
    expect(r.body.data.reason).toBe('gateway_amount_exceeds_key_cap');
    expect(r.body.data.can_retry).toBe(true);
  });

  it('keeps no secret, number or key in what it logs when the gateway is unavailable', async () => {
    const { h, buyer, d } = await setup();
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const phone = '0712987654';
    h.net.fault = 'html404';
    await pay(buyer, d.id, { phone });
    const text = spy.mock.calls.flat().join(' ');
    spy.mockRestore();
    expect(text).toContain('gateway unavailable');
    for (const secret of ['sk_test_fake', phone, '712987654', 'Bearer']) expect(text).not.toContain(secret);
  });
});
