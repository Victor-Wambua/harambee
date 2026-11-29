import { describe, expect, it } from 'vitest';
import { createUsers, fund, harness, key, makeDrive, paid, pledge, recordCash, signedIn } from './helpers';

describe('the committee desk', () => {
  it('shows who has paid, partly paid or not paid, only to the committee', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const a = await pledge(h.client(), d.id, { amount: 2000, name: 'Alpha', phone: '0711000001' });
    const b = await pledge(h.client(), d.id, { amount: 1000, name: 'Beta', phone: '0711000002' });
    await pledge(h.client(), d.id, { amount: 500, phone: '0711000003' });
    await paid(h, d.id, { amount: 1000, pledge_id: a.body.data.id });
    await paid(h, d.id, { amount: 1000, pledge_id: b.body.data.id });
    const desk = (await (await d.as('treasurer')).get(`/api/d/${d.id}/desk`)).body.data;
    expect(Object.fromEntries(desk.pledges.map((p: any) => [p.who, p.state]))).toMatchObject({
      Alpha: 'partly',
      Beta: 'fulfilled',
    });
    expect(desk.pledges.find((p: any) => p.who.startsWith('07'))).toMatchObject({
      state: 'unpaid',
      masked: expect.stringMatching(/^07\*\* \*\*\* 003$/),
    });
    const pub = JSON.stringify((await h.client().get(`/api/pub/drives/${d.id}`)).body);
    expect(pub).not.toContain('Alpha');
    expect(pub).not.toMatch(/07\*\* \*\*\*/);
    expect((await (await (await makeDrive(h)).as('treasurer')).get(`/api/d/${d.id}/desk`)).status).toBe(404);
  });

  it('puts overdue promises first and lists what waits for the signed-in member', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await pledge(h.client(), d.id, { amount: 300, promise_date: '2026-12-15' });
    await pledge(h.client(), d.id, { amount: 400, promise_date: '2026-11-28' });
    h.advance(3 * 86_400_000); // days later: the earlier sessions have timed out, so sign in again
    const t = await signedIn(h, d.users.treasurer);
    await recordCash(t, d, { amount: 100 });
    const chairDesk = (await (await signedIn(h, d.users.chair)).get(`/api/d/${d.id}/desk`)).body.data;
    expect(chairDesk.pledges.map((p: any) => p.timing)).toEqual(['overdue', 'upcoming']);
    expect(chairDesk.waiting_for_me).toBe(1);
    const treasurerDesk = (await t.get(`/api/d/${d.id}/desk`)).body.data;
    expect(treasurerDesk.waiting_for_me).toBe(0);
    expect(treasurerDesk.cash[0].can_decide).toBe(false);
  });

  it('drafts a reminder that is never sent, never holds a number, and goes only for an unpaid pledge', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const p = await pledge(h.client(), d.id, { amount: 1500, name: 'Wambui', phone: '0711555444' });
    const t = await d.as('treasurer');
    const r = await t.post(`/api/d/${d.id}/reminders`, { pledge_id: p.body.data.id });
    expect(r.status).toBe(200);
    expect(r.body.data.sent).toBe(false);
    for (const part of ['KES 1,500', 'Wambui', `/p/${p.body.data.id}`]) expect(r.body.data.text).toContain(part);
    expect(r.body.data.text).not.toMatch(/0711555444|711555444/);
    expect(r.body.data.text).not.toMatch(/owe|!/);
    expect((await (await d.as('chair')).post(`/api/d/${d.id}/reminders`, { pledge_id: p.body.data.id })).status).toBe(
      403,
    );
    await paid(h, d.id, { amount: 1500, pledge_id: p.body.data.id });
    expect((await t.post(`/api/d/${d.id}/reminders`, { pledge_id: p.body.data.id })).status).toBe(409);
    expect((await t.post(`/api/d/${d.id}/reminders`, { pledge_id: 'aaaaaaaaaaaaaaaaaaaa' })).status).toBe(404);
  });

  it('shows the same money to every member and matches the public ledger', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 2000);
    await paid(h, d.id, { amount: 500 });
    const figures = [];
    for (const role of ['chair', 'treasurer', 'secretary', 'signatory'] as const)
      figures.push((await (await d.as(role)).get(`/api/d/${d.id}/desk`)).body.data.money);
    for (const f of figures) expect(f).toEqual(figures[0]);
    expect(figures[0]).toMatchObject({ raised: 2500, cash: 2000, mpesa: 500, balance: 2500 });
  });
});

describe('creating a drive', () => {
  const body = (d: Awaited<ReturnType<typeof makeDrive>>, over: Record<string, unknown> = {}) => ({
    client_key: key(),
    title: 'Wedding fund',
    purpose: 'Help towards a wedding. Invented for the tests.',
    occasion: 'wedding',
    target: 50000,
    deadline: '2026-12-30',
    payoutKind: 'number',
    payoutLabel: 'Phone 0700 000 000 (test)',
    committee: {
      chair: d.users.chair.id,
      treasurer: d.users.treasurer.id,
      secretary: d.users.secretary.id,
      signatory: d.users.signatory.id,
    },
    ...over,
  });

  it('needs the chair to be the person creating it, four different people, and valid terms', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const chair = await d.as('chair');
    const [outsider] = await createUsers(1);
    const base = body(d);
    const attempts: [Record<string, unknown>, string][] = [
      [{ title: 'ab' }, 'title'],
      [{ target: 12.5 }, 'target'],
      [{ deadline: '2026-11-01' }, 'deadline'],
      [{ committee: { ...base.committee, secretary: d.users.chair.id } }, 'committee.secretary'],
      [{ committee: { ...base.committee, chair: outsider!.id } }, 'committee.chair'],
      [{ committee: { ...base.committee, signatory: 'usr_nobody' } }, 'committee.treasurer'],
    ];
    for (const [over, field] of attempts) {
      const r = await chair.post('/api/drives', { ...base, client_key: key(), ...over });
      expect(r.status, JSON.stringify(over)).toBe(422);
      expect(r.body.error.field).toBe(field);
    }
    const ok = await chair.post('/api/drives', base);
    expect(ok.status).toBe(201);
    expect((await chair.post('/api/drives', base)).body.data.id).toBe(ok.body.data.id); // the same submission twice is one drive
    expect((await chair.get('/api/session')).body.data.session.drives.map((x: any) => x.id)).toContain(ok.body.data.id);
  });

  it('limits how many drives one person starts in an hour', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const chair = await d.as('chair');
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await chair.post('/api/drives', body(d, { title: `Drive ${i}` }))).status;
    expect(last).toBe(429);
  });
});
