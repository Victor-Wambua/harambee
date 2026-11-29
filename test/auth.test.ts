import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { LIMITS } from '../worker/lib/ratelimit';
import { DRIVE_BODY, createUsers, harness, key, makeDrive, signedIn } from './helpers';

async function setup(opts: Parameters<typeof harness>[0] = {}) {
  const h = harness(opts);
  const [u] = await createUsers(1);
  return { h, u: u! };
}

describe('signing in', () => {
  it('signs in with the right PIN and sets safe cookies', async () => {
    const { h, u } = await setup();
    const r = await h.client().post('/api/auth/login', { user_id: u.id, pin: u.pin });
    expect(r.status).toBe(200);
    expect(r.body.data.user).toEqual({ id: u.id, name: u.name });
    const cookies = r.res.headers.getSetCookie();
    const session = cookies.find((x) => x.startsWith('hb_session='))!;
    for (const flag of [/HttpOnly/i, /Secure/i, /SameSite=Strict/i]) expect(session).toMatch(flag);
    const csrf = cookies.find((x) => x.startsWith('hb_csrf='))!;
    expect(csrf).toMatch(/Secure/i);
    expect(csrf).toMatch(/SameSite=Strict/i);
    expect(r.body.data.csrf).toBeTruthy();
  });

  it('drops the Secure flag only over plain http (a local run), never on https', async () => {
    const { h, u } = await setup();
    const res = await h.app.request(
      'http://localhost:8790/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '100.64.200.1' },
        body: JSON.stringify({ user_id: u.id, pin: u.pin }),
      },
      h.env,
    );
    expect(res.status).toBe(200);
    const cookies = res.headers.getSetCookie();
    expect(cookies.length).toBe(2);
    for (const c of cookies) {
      expect(c).not.toMatch(/Secure/i);
      expect(c).toMatch(/SameSite=Strict/i);
    }
  });

  it('says how many tries are left, then locks the person out with a back-off', async () => {
    const { h, u } = await setup();
    const c = h.client();
    const first = await c.post('/api/auth/login', { user_id: u.id, pin: '111222' });
    expect(first.status).toBe(401);
    expect(first.body.error.message).toContain('4 tries left');
    for (let i = 0; i < 3; i++) await c.post('/api/auth/login', { user_id: u.id, pin: '111222' });
    const fifth = await c.post('/api/auth/login', { user_id: u.id, pin: '111222' });
    expect(fifth.status).toBe(429);
    expect(fifth.body.error.code).toBe('locked');
    expect(Number(fifth.res.headers.get('Retry-After'))).toBe(30);
    expect((await c.post('/api/auth/login', { user_id: u.id, pin: u.pin })).status).toBe(429); // the right PIN is refused while locked out
    h.advance(31_000);
    expect((await c.post('/api/auth/login', { user_id: u.id, pin: u.pin })).status).toBe(200);
  });

  it('doubles the wait with each further miss, up to an hour', async () => {
    const { h, u } = await setup();
    const c = h.client();
    const waits: number[] = [];
    for (let i = 0; i < 9; i++) {
      const r = await c.post('/api/auth/login', { user_id: u.id, pin: '111222' });
      if (r.status === 429) {
        waits.push(Number(r.res.headers.get('Retry-After')));
        h.advance(Number(r.res.headers.get('Retry-After')) * 1000 + 1);
      }
    }
    expect(waits).toEqual([30, 60, 120, 240, 480]);
  });

  it('refuses an address after too many failed sign-ins, whoever they were for', async () => {
    const { h, u } = await setup();
    const c = h.client('192.0.2.77');
    for (let i = 0; i < LIMITS.loginFailuresPerAddress.max; i++)
      await c.post('/api/auth/login', { user_id: `nobody-${i}`, pin: '111222' });
    const r = await c.post('/api/auth/login', { user_id: u.id, pin: u.pin });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('rate_limited');
    expect((await h.client('192.0.2.78').post('/api/auth/login', { user_id: u.id, pin: u.pin })).status).toBe(200);
  });

  it('does not say whether the name or the PIN was wrong', async () => {
    const { h, u } = await setup();
    const c = h.client();
    const noUser = await c.post('/api/auth/login', { user_id: 'nobody', pin: '482913' });
    expect(noUser.status).toBe(401);
    expect(noUser.body.error.message).toBe('Wrong name or PIN.');
    expect((await c.post('/api/auth/login', { user_id: u.id, pin: '12' })).status).toBe(422);
    expect((await c.post('/api/auth/login', { user_id: u.id, pin: 123456 as never })).status).toBe(422);
  });

  it('accepts the published demo PIN only in demo mode, and stores a hash of it', async () => {
    const on = harness();
    expect((await on.client().post('/api/auth/login', { user_id: 'usr_wanjiru', pin: '000000' })).status).toBe(401);
    expect(
      (await on.client('192.0.2.90').post('/api/auth/login', { user_id: 'usr_wanjiru', pin: '246810' })).status,
    ).toBe(200);
    const row = await env.DB.prepare('SELECT pin_hash, pin_salt, pin_iterations FROM users WHERE id = ?')
      .bind('usr_wanjiru')
      .first<any>();
    expect(row.pin_hash).toBeTruthy();
    expect(row.pin_hash).not.toContain('246810');
    expect(row.pin_iterations).toBe(20000);
    expect(
      (await on.client().get('/api/session')).body.data.login_users.find((u: any) => u.id === 'usr_wanjiru').demo_pin,
    ).toBe('246810');
    const off = harness({ env: { DEMO_MODE: 'false' } });
    expect((await off.client().get('/api/session')).body.data.login_users.every((u: any) => !('demo_pin' in u))).toBe(
      true,
    );
    expect(
      (await off.client('192.0.2.91').post('/api/auth/login', { user_id: 'usr_otieno', pin: '135792' })).status,
    ).toBe(401);
  });

  it('lists only people who sit on a committee outside demo mode', async () => {
    const off = harness({ env: { DEMO_MODE: 'false' } });
    const [loner] = await createUsers(1);
    const d = await makeDrive(off);
    const ids = (await off.client().get('/api/session')).body.data.login_users.map((u: any) => u.id);
    expect(ids).toContain(d.users.chair.id);
    expect(ids).not.toContain(loner!.id);
    expect((await harness().client().get('/api/session')).body.data.login_users.map((u: any) => u.id)).toContain(
      loner!.id,
    );
  });
});

describe('sessions', () => {
  it('needs a session for every committee route', async () => {
    const { h } = await setup();
    const d = await makeDrive(h);
    const c = h.client();
    for (const [m, p] of [
      ['POST', '/api/drives'],
      ['GET', `/api/d/${d.id}/desk`],
      ['POST', `/api/d/${d.id}/cash`],
      ['POST', `/api/d/${d.id}/spend`],
      ['POST', `/api/d/${d.id}/closure`],
      ['POST', `/api/d/${d.id}/reminders`],
      ['POST', '/api/auth/lock'],
    ] as const) {
      expect((await c.json(m, p, m === 'POST' ? {} : undefined)).status, `${m} ${p}`).toBe(401);
    }
  });

  it('refuses a state change without the CSRF token, with a wrong one, or from another origin', async () => {
    const { h, u } = await setup();
    const [a, b, c2] = await createUsers(3);
    const c = await signedIn(h, u);
    const body = {
      client_key: 'k'.repeat(20),
      ...DRIVE_BODY,
      committee: { chair: u.id, treasurer: a!.id, secretary: b!.id, signatory: c2!.id },
    };
    const good = c.csrf;
    c.csrf = '';
    expect((await c.post('/api/drives', body)).body.error.code).toBe('csrf');
    c.csrf = 'wrong';
    expect((await c.post('/api/drives', body)).status).toBe(403);
    c.csrf = good;
    const cross = await c.post('/api/drives', body, { Origin: 'https://evil.example' });
    expect(cross.status).toBe(403);
    expect(cross.body.error.code).toBe('bad_origin');
    expect((await c.post('/api/drives', body, { Origin: 'https://harambee.test' })).status).toBe(201);
  });

  it('refuses a cross-site request on the public routes as well', async () => {
    const { h } = await setup();
    const d = await makeDrive(h);
    expect(
      (await h.client().post(`/api/pub/drives/${d.id}/report`, { reason: 'fake' }, { Origin: 'https://evil.example' }))
        .status,
    ).toBe(403);
  });

  it('locks after inactivity, unlocks with the PIN, and a lockout there ends the session', async () => {
    const { h, u } = await setup();
    const c = await signedIn(h, u);
    expect((await c.get('/api/session')).status).toBe(200);
    expect((await c.post('/api/auth/lock')).status).toBe(200);
    expect((await c.post('/api/auth/lock')).status).toBe(423);
    expect((await c.post('/api/auth/unlock', { pin: '111222' })).status).toBe(401);
    expect((await c.post('/api/auth/unlock', { pin: u.pin })).status).toBe(200);
    h.advance(181_000);
    const idle = await c.post('/api/auth/lock');
    expect(idle.status).toBe(423);
    expect(idle.body.error.code).toBe('locked_session');
    let last = 0;
    for (let i = 0; i < 5; i++) last = (await c.post('/api/auth/unlock', { pin: '111222' })).status;
    expect(last).toBe(429);
    expect((await c.post('/api/auth/lock')).status).toBe(401); // the session was ended
  });

  it('does not count status polls as activity', async () => {
    const { h } = await setup();
    const d = await makeDrive(h);
    const c = await d.as('treasurer');
    h.advance(100_000);
    expect((await c.get(`/api/d/${d.id}/desk`, { 'X-Background': '1' })).status).toBe(200);
    h.advance(100_000);
    expect((await c.get(`/api/d/${d.id}/desk`)).status).toBe(423);
  });

  it('ends after 12 hours, and signing out revokes the session', async () => {
    const { h, u } = await setup();
    const c = await signedIn(h, u);
    const cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    expect((await c.post('/api/auth/logout')).status).toBe(200);
    expect((await h.client().post('/api/auth/lock', {}, { Cookie: cookie })).status).toBe(401);
    const d = await signedIn(h, u);
    h.advance(12 * 3_600_000 + 1000);
    expect((await d.post('/api/auth/lock')).status).toBe(401);
  });

  it('refuses a tampered or foreign session cookie', async () => {
    const { h, u } = await setup();
    const c = await signedIn(h, u);
    const [sid, sig] = c.cookies.get('hb_session')!.split('.');
    for (const bad of [`${sid}.${'0'.repeat(sig!.length)}`, `${'a'.repeat(48)}.${sig}`, sid!, 'junk', '']) {
      expect((await h.client().post('/api/auth/lock', {}, { Cookie: `hb_session=${bad}` })).status, bad).toBe(401);
    }
  });

  it('does not accept an unconfigured deployment', async () => {
    const h = harness({ env: { SIGNING_SECRET: 'short' } });
    const r = await h.client().get('/api/session');
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('not_configured');
    expect((await h.client().get('/api/health')).body.data.configured).toBe(false);
  });

  it('treats a blank or whitespace-only secret as not configured, and trims a pasted newline', async () => {
    for (const blank of ['', '   ', '\n'])
      expect(
        (
          await harness({ env: { GATEWAY_SECRET_KEY: blank } })
            .client()
            .get('/api/session')
        ).status,
        JSON.stringify(blank),
      ).toBe(503);
    for (const malformed of ['two words here', 'line one\nline two', 'x'.repeat(201)])
      expect(
        (
          await harness({ env: { GATEWAY_SECRET_KEY: malformed } })
            .client()
            .get('/api/session')
        ).status,
      ).toBe(503);
    expect(
      (
        await harness({ env: { GATEWAY_SECRET_KEY: 'sk_test_fake_gateway_key\n' } })
          .client()
          .get('/api/session')
      ).status,
    ).toBe(200);
  });
});

describe('roles are checked on the server', () => {
  it('a member of one drive cannot read or change another, and gets the same answer as for a drive that does not exist', async () => {
    const h = harness();
    const a = await makeDrive(h);
    const b = await makeDrive(h);
    const mine = await a.as('chair');
    expect((await mine.get(`/api/d/${b.id}/desk`)).status).toBe(404);
    expect((await mine.get('/api/d/aaaaaaaaaaaaaaaaaaaa/desk')).status).toBe(404);
    expect((await mine.get('/api/d/short/desk')).status).toBe(404);
    expect((await mine.post(`/api/d/${b.id}/closure`, { disposition: 'returned' })).status).toBe(404);
  });

  it('each role can do only its own part (a role table)', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const table: [string, string, unknown, Record<string, number>][] = [
      [
        'POST',
        `/api/d/${d.id}/cash`,
        { amount: 100, given_by: 'X', counted_by: d.members.secretary },
        { chair: 403, treasurer: 201, secretary: 403, signatory: 403 },
      ],
      [
        'POST',
        `/api/d/${d.id}/spend`,
        { amount: 100, payee: 'Pp', purpose: 'Purpose', evidence_ref: 'R1' },
        { chair: 403, treasurer: 422, secretary: 403, signatory: 403 },
      ],
      [
        'POST',
        `/api/d/${d.id}/closure`,
        { disposition: 'returned' },
        { chair: 201, treasurer: 403, secretary: 403, signatory: 403 },
      ],
    ];
    for (const [m, p, body, expected] of table)
      for (const role of ['chair', 'treasurer', 'secretary', 'signatory'] as const) {
        const r = await (await d.as(role)).json(m, p, { ...(body as object), client_key: key() });
        expect(r.status, `${role} ${p}`).toBe(expected[role]);
      }
  });

  it('a user the demo has not put on any drive can sign in but sees nothing', async () => {
    const h = harness();
    const [loner] = await createUsers(1);
    expect((await (await signedIn(h, loner!)).get('/api/session')).body.data.session.drives).toEqual([]);
  });
});
