import { describe, expect, it } from 'vitest';
import { harness, key, makeDrive, newPhone, pay, poll, SETTLE_MS } from './helpers';

const SANDBOX = { GATEWAY_URL: 'https://gateway-sbx.victorwambua004.workers.dev' };

describe('the sandbox environment', () => {
  it('tells the app it is the sandbox, with a flat KES 1 charge, and offers no demo outcomes', async () => {
    const h = harness({ env: SANDBOX });
    expect((await h.client().get('/api/session')).body.data.app).toMatchObject({
      gateway_kind: 'sandbox',
      sandbox_charge_kes: 1,
      scenarios: [],
    });
  });

  it('refuses to send a prompt without the contributor’s acknowledgement, on the server', async () => {
    const h = harness({ env: SANDBOX });
    const d = await makeDrive(h);
    const r = await h
      .client()
      .post(`/api/pub/drives/${d.id}/pay`, { checkout_key: key(), phone: newPhone(), amount: 500 });
    expect(r.status).toBe(422);
    expect(r.body.error).toMatchObject({ code: 'ack_required', field: 'sandbox_ack' });
    expect(h.stub.pushes()).toBe(0);
  });

  it('charges a flat KES 1 whatever was entered, and labels the stand-in', async () => {
    const h = harness({ env: SANDBOX });
    const d = await makeDrive(h);
    const r = await h
      .client()
      .post(`/api/pub/drives/${d.id}/pay`, { checkout_key: key(), phone: newPhone(), amount: 2500, sandbox_ack: true });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ amount: 1, list_amount: 2500, test_charge: true });
    expect(h.stub.payments()[0]!.amount).toBe(1);
  });

  it('does not accept a demo scenario, and does not need the acknowledgement again for a replay', async () => {
    const h = harness({ env: SANDBOX });
    const d = await makeDrive(h);
    const body = { checkout_key: key(), phone: newPhone(), amount: 500, sandbox_ack: true };
    expect((await h.client().post(`/api/pub/drives/${d.id}/pay`, { ...body, scenario: 'success' })).status).toBe(422);
    const first = await h.client().post(`/api/pub/drives/${d.id}/pay`, body);
    const replay = await h.client().post(`/api/pub/drives/${d.id}/pay`, { ...body, sandbox_ack: undefined });
    expect([first.status, replay.status]).toEqual([201, 200]);
    h.advance(SETTLE_MS);
    expect((await poll(h.client(), first.body.data.id)).stage).toBe('paid');
  });

  it('is not the mock: the mock charges what was entered and offers outcomes', async () => {
    const h = harness();
    const app = (await h.client().get('/api/session')).body.data.app;
    expect(app.gateway_kind).toBe('mock');
    expect(app.scenarios.length).toBeGreaterThan(5);
    const d = await makeDrive(h);
    expect((await pay(h.client(), d.id, { amount: 2500 })).body.data).toMatchObject({
      amount: 2500,
      test_charge: false,
    });
  });

  it('treats an address it does not know as unknown, and says so', async () => {
    const h = harness({ env: { GATEWAY_URL: 'https://gateway.example.com' } });
    expect((await h.client().get('/api/session')).body.data.app.gateway_kind).toBe('unknown');
  });
});
