import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { BASE, sampleDrives } from './helpers';

test('every page carries the security headers, and the API is never cached', async ({ request }) => {
  const { open } = await sampleDrives();
  const lines: string[] = [];
  for (const path of ['/', `/d/${open}`, '/sign-in']) {
    const res = await request.get(`${BASE}${path}`);
    const h = res.headers();
    lines.push(
      `GET ${path} -> ${res.status()}`,
      ...[
        'content-security-policy',
        'x-content-type-options',
        'x-frame-options',
        'referrer-policy',
        'permissions-policy',
        'strict-transport-security',
      ].map((k) => `  ${k}: ${h[k] ?? '(missing)'}`),
    );
    expect(h['content-security-policy']).toContain("script-src 'self'");
    expect(h['content-security-policy']).not.toContain('unsafe-inline');
    expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['referrer-policy']).toBe('no-referrer');
    expect(h['permissions-policy']).toContain('camera=()');
  }
  const api = await request.get(`${BASE}/api/pub/drives/${open}`);
  lines.push(
    `GET /api/pub/drives/<id> -> ${api.status()}`,
    `  cache-control: ${api.headers()['cache-control']}`,
    `  content-security-policy: ${api.headers()['content-security-policy']}`,
  );
  expect(api.headers()['cache-control']).toBe('no-store');
  const login = await request.post(`${BASE}/api/auth/login`, { data: { user_id: 'usr_wanjiru', pin: '246810' } });
  const cookies = login
    .headersArray()
    .filter((h) => h.name.toLowerCase() === 'set-cookie')
    .map((h) => h.value);
  lines.push(
    'POST /api/auth/login -> ' + login.status(),
    ...cookies.map((c) => `  set-cookie: ${c.replace(/=[^;]+/, '=<value>')}`),
  );
  const session = cookies.find((c) => c.startsWith('hb_session='))!;
  expect(session).toMatch(/HttpOnly/i);
  expect(session).toMatch(/SameSite=Strict/i);
  mkdirSync('docs/evidence', { recursive: true });
  writeFileSync(
    'docs/evidence/headers.txt',
    `${lines.join('\n')}\n\n(Local run over plain http: the Secure flag is added over https, which every deployment uses. See test/auth.test.ts.)\n`,
  );
});

test('a cross-site request is refused, and a committee route needs a session', async ({ request }) => {
  const { open } = await sampleDrives();
  const cross = await request.post(`${BASE}/api/pub/drives/${open}/report`, {
    data: { reason: 'fake' },
    headers: { Origin: 'https://evil.example' },
  });
  expect(cross.status()).toBe(403);
  expect((await request.get(`${BASE}/api/d/${open}/desk`)).status()).toBe(401);
});
