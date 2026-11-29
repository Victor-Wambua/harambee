/**
 * Operator routes: the owner of the deployment, not a committee member. They are authorised by the OPERATOR_TOKEN secret in
 * a request header (never a cookie, so there is nothing for another site to ride on). Without the secret they do not exist.
 */
import { Hono, type MiddlewareHandler } from 'hono';
import { isSignedId } from '../domain/ids';
import { auditStmt } from '../lib/audit';
import { timingSafeEqual } from '../lib/crypto';
import { ApiError, readJson } from '../lib/http';
import { countSince, hitStmt, LIMITS } from '../lib/ratelimit';
import { resetDemo } from '../services/demo';
import { getDrive } from '../services/state';
import type { AppEnv } from '../types';

const requireOperator: MiddlewareHandler<AppEnv> = async (c, next) => {
  const { cfg, deps } = c.var;
  if (!cfg.operatorToken) throw new ApiError(404, 'not_found', 'No such route.');
  const db = c.env.DB;
  const now = deps.now();
  const { windowMs, max } = LIMITS.operatorFailuresPerAddress;
  const bucket = `operator-fail:${c.var.ipHash}`;
  const recent = await countSince(db, bucket, now - windowMs);
  if (recent.count >= max)
    throw new ApiError(
      429,
      'rate_limited',
      'Too many wrong tokens. Wait and try again.',
      undefined,
      Math.ceil(windowMs / 1000),
    );
  const sent = c.req.header('X-Operator-Token') ?? '';
  if (!sent || !timingSafeEqual(sent, cfg.operatorToken)) {
    await hitStmt(db, bucket, now).run();
    throw new ApiError(401, 'bad_operator_token', 'The operator token is wrong.');
  }
  await next();
};

export function operatorRoutes() {
  const r = new Hono<AppEnv>();
  r.use('/operator/*', requireOperator);

  r.post('/operator/reset', async (c) => {
    const { cfg, deps, ipHash } = c.var;
    return c.json({ data: await resetDemo({ db: c.env.DB, cfg, now: deps.now, ipHash }, 'operator', 'manual') });
  });

  r.get('/operator/reports', async (c) => {
    const rows = await c.env.DB.prepare(
      `SELECT d.id, d.title, d.status, d.held,
         (SELECT COUNT(*) FROM reports r WHERE r.drive_id = d.id AND r.reviewed = 0) AS open_reports,
         (SELECT COUNT(*) FROM reports r WHERE r.drive_id = d.id) AS all_reports
       FROM drives d WHERE d.held = 1 OR EXISTS (SELECT 1 FROM reports r WHERE r.drive_id = d.id AND r.reviewed = 0)
       ORDER BY d.held DESC, open_reports DESC LIMIT 50`,
    ).all<{ id: string; title: string; status: string; held: number; open_reports: number; all_reports: number }>();
    return c.json({ data: rows.results.map((d) => ({ ...d, held: d.held === 1 })) });
  });

  /** Lifts a hold (reports reviewed) or puts a drive on hold by hand. */
  r.post('/operator/drives/:id/hold', async (c) => {
    const { cfg, deps, ipHash } = c.var;
    const id = c.req.param('id');
    if (!(await isSignedId(cfg.signingSecret, 'drive', id))) throw new ApiError(404, 'not_found', 'No such drive.');
    if (!(await getDrive(c.env.DB, id))) throw new ApiError(404, 'not_found', 'No such drive.');
    const body = await readJson(c.req.raw);
    if (typeof body.held !== 'boolean')
      throw new ApiError(422, 'validation_error', 'Say whether to hold or lift.', 'held');
    const db = c.env.DB;
    await db.batch([
      db.prepare('UPDATE drives SET held = ? WHERE id = ?').bind(body.held ? 1 : 0, id),
      ...(body.held ? [] : [db.prepare('UPDATE reports SET reviewed = 1 WHERE drive_id = ?').bind(id)]),
      auditStmt(db, deps.now(), {
        driveId: id,
        actorId: 'operator',
        action: body.held ? 'drive_held_by_operator' : 'drive_hold_lifted',
        subject: id,
        ipHash,
      }),
    ]);
    return c.json({ data: { held: body.held } });
  });

  return r;
}
