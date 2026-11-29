import { Hono } from 'hono';
import { checkPin, clearCookies, loadSession, login, requireAuth } from '../auth';
import { DEMO_PINS } from '../demo';
import { auditStmt } from '../lib/audit';
import { ApiError, readJson, str } from '../lib/http';
import { isValidPin } from '../lib/pin';
import { myDrives } from '../services/drives';
import { appInfo } from '../services/views';
import type { AppEnv, UserRow } from '../types';

const publicUser = (u: UserRow) => ({ id: u.id, name: u.name });

export function authRoutes() {
  const r = new Hono<AppEnv>();

  /** Everything the app needs on start: settings, the sign-in list, and the current user if signed in. */
  r.get('/session', async (c) => {
    const { cfg } = c.var;
    const db = c.env.DB;
    // The demo lists every sample person so a visitor can try each role. A real deployment lists only people who sit on a
    // committee (their names are on the public drive pages already).
    const users = (
      await db
        .prepare(
          `SELECT id, name FROM users WHERE active = 1 AND (? = 1 OR EXISTS (SELECT 1 FROM committee_members m WHERE m.user_id = users.id)) ORDER BY name`,
        )
        .bind(cfg.demoMode ? 1 : 0)
        .all<Pick<UserRow, 'id' | 'name'>>()
    ).results;
    const state = await loadSession(c);
    return c.json({
      data: {
        app: appInfo(cfg),
        login_users: users.map((u) => ({
          id: u.id,
          name: u.name,
          ...(cfg.demoMode && DEMO_PINS[u.id] ? { demo_pin: DEMO_PINS[u.id] } : {}),
        })),
        session: state
          ? {
              locked: state.locked,
              user: publicUser(state.auth.user),
              drives: state.locked ? [] : await myDrives(db, state.auth.user),
            }
          : null,
      },
    });
  });

  r.post('/auth/login', async (c) => {
    const body = await readJson(c.req.raw);
    const userId = str(body, 'user_id', { max: 64 });
    const { user, csrf } = await login(c, userId, typeof body.pin === 'string' ? body.pin : '');
    return c.json({ data: { user: publicUser(user), drives: await myDrives(c.env.DB, user), csrf } });
  });

  r.post('/auth/unlock', requireAuth, async (c) => {
    const body = await readJson(c.req.raw);
    const pin = typeof body.pin === 'string' ? body.pin : '';
    if (!isValidPin(pin)) throw new ApiError(422, 'validation_error', 'PIN must be 6 digits.', 'pin');
    const { auth } = c.var;
    const db = c.env.DB;
    try {
      await checkPin(c, auth.user, pin, 'unlock');
    } catch (e) {
      // A lockout on the lock screen also ends the session: someone else may be trying PINs.
      if (e instanceof ApiError && e.code === 'locked') {
        await db
          .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?')
          .bind(c.var.deps.now(), auth.sessionId)
          .run();
        clearCookies(c);
      }
      throw e;
    }
    const now = c.var.deps.now();
    await db.batch([
      db.prepare('UPDATE sessions SET last_active_at = ? WHERE id = ?').bind(now, auth.sessionId),
      auditStmt(db, now, {
        driveId: null,
        actorId: auth.user.id,
        action: 'unlock',
        subject: auth.user.id,
        ipHash: c.var.ipHash,
      }),
    ]);
    return c.json({ data: { user: publicUser(auth.user), drives: await myDrives(db, auth.user) } });
  });

  /** Locks now (the "Lock" button). The next call needs the PIN. */
  r.post('/auth/lock', requireAuth, async (c) => {
    await c.env.DB.prepare('UPDATE sessions SET last_active_at = 0 WHERE id = ?').bind(c.var.auth.sessionId).run();
    return c.json({ data: { locked: true } });
  });

  r.post('/auth/logout', requireAuth, async (c) => {
    const { auth, deps } = c.var;
    const db = c.env.DB;
    const now = deps.now();
    await db.batch([
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').bind(now, auth.sessionId),
      auditStmt(db, now, {
        driveId: null,
        actorId: auth.user.id,
        action: 'logout',
        subject: auth.user.id,
        ipHash: c.var.ipHash,
      }),
    ]);
    clearCookies(c);
    return c.json({ data: { ok: true } });
  });

  return r;
}
