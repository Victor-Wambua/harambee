/**
 * Committee routes: a signed-in member of the drive in the URL. The role is resolved on the server for every request
 * (`requireSeat`); nothing here trusts the app to hide a button.
 */
import { Hono, type Context } from 'hono';
import { requireSeat } from '../auth';
import { allocate } from '../domain/pledges';
import { auditStmt } from '../lib/audit';
import { ApiError, clientKey, readJson, str } from '../lib/http';
import { nairobiDate } from '../../shared/time';
import { getContribution, checkNote, resolveContribution, type Resolution } from '../services/contributions';
import { decide, proposeClosure, proposeSpend, recordCash, type Decision } from '../services/decisions';
import { deskView, reminderText } from '../services/desk';
import { createDrive, type DriveCtx } from '../services/drives';
import { getPledge } from '../services/pledges';
import { countedPayments } from '../services/state';
import type { AppEnv } from '../types';
import { payCtx } from './public';

const driveCtx = (c: Context<AppEnv>): DriveCtx => ({
  db: c.env.DB,
  cfg: c.var.cfg,
  now: c.var.deps.now,
  ipHash: c.var.ipHash,
});

const decisionOf = (body: Record<string, unknown>): Decision => {
  if (body.decision !== 'approve' && body.decision !== 'reject')
    throw new ApiError(422, 'validation_error', 'Choose approve or reject.', 'decision');
  return body.decision;
};

const optionalNote = (body: Record<string, unknown>): string | null => {
  const n = str(body, 'note', { optional: true, max: 120 });
  return n === '' ? null : n;
};

export function committeeRoutes() {
  const r = new Hono<AppEnv>();

  r.post('/drives', async (c) => {
    const body = await readJson(c.req.raw);
    const { drive, created } = await createDrive(driveCtx(c), c.var.auth, clientKey(body, 'client_key'), body);
    return c.json({ data: { id: drive.id } }, created ? 201 : 200);
  });

  r.use('/d/:id/*', requireSeat);

  r.get('/d/:id/desk', async (c) => c.json({ data: await deskView(driveCtx(c), c.var.seat) }));

  r.post('/d/:id/cash', async (c) => {
    const body = await readJson(c.req.raw);
    const { entry, created } = await recordCash(driveCtx(c), c.var.seat, {
      client_key: clientKey(body, 'client_key'),
      amount: body.amount,
      given_by: body.given_by,
      show_name: body.show_name,
      counted_by: body.counted_by,
      pledge_id: body.pledge_id,
      note: body.note,
    });
    return c.json({ data: { id: entry.id, status: entry.status } }, created ? 201 : 200);
  });

  r.post('/d/:id/cash/:cid/decision', async (c) => {
    const body = await readJson(c.req.raw);
    const decision = decisionOf(body);
    await decide(driveCtx(c), c.var.seat, 'cash', c.req.param('cid'), decision, optionalNote(body));
    return c.json({ data: { ok: true, decision } });
  });

  r.post('/d/:id/spend', async (c) => {
    const body = await readJson(c.req.raw);
    const { spend, created } = await proposeSpend(driveCtx(c), c.var.seat, {
      client_key: clientKey(body, 'client_key'),
      amount: body.amount,
      payee: body.payee,
      purpose: body.purpose,
      evidence_ref: body.evidence_ref,
    });
    return c.json({ data: { id: spend.id, status: spend.status } }, created ? 201 : 200);
  });

  r.post('/d/:id/spend/:did/decision', async (c) => {
    const body = await readJson(c.req.raw);
    const decision = decisionOf(body);
    await decide(driveCtx(c), c.var.seat, 'disbursement', c.req.param('did'), decision, optionalNote(body));
    return c.json({ data: { ok: true, decision } });
  });

  r.post('/d/:id/closure', async (c) => {
    const body = await readJson(c.req.raw);
    const closure = await proposeClosure(driveCtx(c), c.var.seat, {
      disposition: body.disposition,
      carried_to: body.carried_to,
    });
    return c.json({ data: { id: closure.id, status: closure.status } }, 201);
  });

  r.post('/d/:id/closure/:xid/decision', async (c) => {
    const body = await readJson(c.req.raw);
    const decision = decisionOf(body);
    await decide(driveCtx(c), c.var.seat, 'closure', c.req.param('xid'), decision, optionalNote(body));
    return c.json({ data: { ok: true, decision } });
  });

  r.post('/d/:id/contributions/:cid/resolve', async (c) => {
    const body = await readJson(c.req.raw);
    const ctx = payCtx(c);
    const { drive, member } = c.var.seat;
    const row = await getContribution(ctx.db, c.req.param('cid'));
    if (!row || row.drive_id !== drive.id) throw new ApiError(404, 'not_found', 'No such payment.');
    const resolution = body.resolution;
    if (resolution !== 'recorded' && resolution !== 'not_received' && resolution !== 'acknowledged')
      throw new ApiError(422, 'validation_error', 'Choose what to do with this payment.', 'resolution');
    await resolveContribution(ctx, member, drive, row, resolution as Resolution, checkNote(body.note));
    return c.json({ data: { ok: true } });
  });

  /** A draft reminder for the treasurer to copy. Nothing is sent, and the number is never in it. */
  r.post('/d/:id/reminders', async (c) => {
    const body = await readJson(c.req.raw);
    const { drive, member } = c.var.seat;
    if (member.role !== 'treasurer') throw new ApiError(403, 'forbidden', 'Only the treasurer drafts reminders.');
    const id = str(body, 'pledge_id', { max: 40 });
    const db = c.env.DB;
    const p = await getPledge(db, id);
    if (!p || p.drive_id !== drive.id || p.status !== 'active') throw new ApiError(404, 'not_found', 'No such pledge.');
    const paid = await countedPayments(db, drive.id);
    const view = allocate(
      [{ id: p.id, amount: p.amount, promiseDate: p.promise_date, status: p.status }],
      paid.filter((x) => x.pledgeId === p.id),
      nairobiDate(c.var.deps.now()),
    ).pledges[0]!;
    if (view.remaining === 0) throw new ApiError(409, 'nothing_due', 'This pledge is fully paid.');
    await db.batch([
      auditStmt(db, c.var.deps.now(), {
        driveId: drive.id,
        actorId: member.user_id,
        action: 'reminder_drafted',
        subject: p.id,
        ipHash: c.var.ipHash,
      }),
    ]);
    return c.json({
      data: {
        text: reminderText({
          name: p.name,
          title: drive.title,
          remaining: view.remaining,
          promiseDate: p.promise_date,
          url: `${new URL(c.req.url).origin}/p/${p.id}`,
        }),
        sent: false,
      },
    });
  });

  return r;
}
