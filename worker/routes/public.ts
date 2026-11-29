/** Public routes: no account, no cookie. The unguessable ids in the URLs are the contributor's capability. */
import { Hono, type Context } from 'hono';
import { REPORT_REASONS, type ReportReason } from '../domain/report-hold';
import { ApiError, clientKey, readJson, str } from '../lib/http';
import {
  getContribution,
  isContributionId,
  progressContribution,
  resendNow,
  startContribution,
  type PayCtx,
} from '../services/contributions';
import { listedDrives, loadPublicDrive, publicDriveView, type DriveCtx } from '../services/drives';
import { ledgerCsvFor, publicLedger } from '../services/ledger-view';
import { createPledge, pledgeView, withdrawPledge } from '../services/pledges';
import { forgetContributor, receiptView, verifyCode, type ReceiptCtx } from '../services/receipts';
import { reportDrive } from '../services/reports';
import { getDrive } from '../services/state';
import { contributionView } from '../services/views';
import type { AppEnv } from '../types';

const driveCtx = (c: Context<AppEnv>): DriveCtx => ({
  db: c.env.DB,
  cfg: c.var.cfg,
  now: c.var.deps.now,
  ipHash: c.var.ipHash,
});
export const payCtx = (c: Context<AppEnv>): PayCtx => ({ ...driveCtx(c), gateway: c.var.deps.gateway(c.var.cfg) });
const receiptCtx = (c: Context<AppEnv>): ReceiptCtx => driveCtx(c);
const notFound = (what: string) => new ApiError(404, 'not_found', `No such ${what}.`);

async function contributionFor(c: Context<AppEnv>, id: string, mode: 'poll' | 'resend') {
  if (!isContributionId(id)) throw notFound('payment');
  const ctx = payCtx(c);
  const row = await getContribution(ctx.db, id);
  if (!row) throw notFound('payment');
  const fresh = mode === 'poll' ? await progressContribution(ctx, row) : await resendNow(ctx, row);
  const drive = (await getDrive(ctx.db, fresh.drive_id))!;
  const receipt =
    fresh.counted === 1
      ? await ctx.db.prepare('SELECT id FROM receipts WHERE contribution_id = ?').bind(fresh.id).first<{ id: string }>()
      : null;
  return contributionView(fresh, {
    cfg: ctx.cfg,
    drive: { id: drive.id, title: drive.title, status: drive.status },
    receiptId: receipt?.id ?? null,
    now: ctx.now(),
  });
}

export function publicRoutes() {
  const r = new Hono<AppEnv>();

  r.get('/pub/drives', async (c) => c.json({ data: await listedDrives(driveCtx(c)) }));

  r.get('/pub/drives/:id', async (c) => {
    const ctx = driveCtx(c);
    return c.json({ data: await publicDriveView(ctx, await loadPublicDrive(ctx, c.req.param('id'))) });
  });

  r.post('/pub/drives/:id/pledges', async (c) => {
    const ctx = driveCtx(c);
    const drive = await loadPublicDrive(ctx, c.req.param('id'));
    const body = await readJson(c.req.raw);
    const { pledge, created } = await createPledge(ctx, drive, {
      client_key: clientKey(body, 'client_key'),
      amount: body.amount,
      name: body.name,
      show_name: body.show_name,
      promise_date: body.promise_date,
      phone: body.phone,
    });
    return c.json({ data: await pledgeView(ctx, pledge.id) }, created ? 201 : 200);
  });

  r.get('/pub/pledges/:id', async (c) => c.json({ data: await pledgeView(driveCtx(c), c.req.param('id')) }));
  r.post('/pub/pledges/:id/withdraw', async (c) =>
    c.json({ data: await withdrawPledge(driveCtx(c), c.req.param('id')) }),
  );

  r.post('/pub/drives/:id/pay', async (c) => {
    const ctx = payCtx(c);
    const drive = await loadPublicDrive(ctx, c.req.param('id'));
    const body = await readJson(c.req.raw);
    const scenario = typeof body.scenario === 'string' && body.scenario ? body.scenario : undefined;
    const { contribution, created } = await startContribution(ctx, drive, {
      checkout_key: clientKey(body, 'checkout_key'),
      phone: body.phone,
      amount: body.amount,
      pledge_id: body.pledge_id,
      name: body.name,
      show_name: body.show_name,
      scenario,
      sandbox_ack: body.sandbox_ack === true,
    });
    return c.json({ data: await contributionFor(c, contribution.id, 'poll') }, created ? 201 : 200);
  });

  r.get('/pub/contributions/:id', async (c) => c.json({ data: await contributionFor(c, c.req.param('id'), 'poll') }));
  r.post('/pub/contributions/:id/resend', async (c) =>
    c.json({ data: await contributionFor(c, c.req.param('id'), 'resend') }),
  );

  r.get('/pub/drives/:id/ledger', async (c) => {
    const ctx = driveCtx(c);
    return c.json({ data: await publicLedger(ctx, await loadPublicDrive(ctx, c.req.param('id'))) });
  });

  r.get('/pub/drives/:id/ledger.csv', async (c) => {
    const ctx = driveCtx(c);
    const drive = await loadPublicDrive(ctx, c.req.param('id'));
    return new Response(await ledgerCsvFor(ctx, drive), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="harambee-ledger-${drive.id.slice(0, 8)}.csv"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  r.post('/pub/drives/:id/report', async (c) => {
    const ctx = driveCtx(c);
    const drive = await loadPublicDrive(ctx, c.req.param('id'));
    const body = await readJson(c.req.raw);
    const reason = str(body, 'reason', { max: 30 });
    if (!(REPORT_REASONS as readonly string[]).includes(reason))
      throw new ApiError(422, 'validation_error', 'Choose one of the reasons.', 'reason');
    const note = str(body, 'note', { optional: true, max: 200 });
    const out = await reportDrive(ctx, drive, reason as ReportReason, note || null);
    return c.json({ data: { reported: true, held: out.held } }, 201);
  });

  r.get('/pub/receipts/:id', async (c) => c.json({ data: await receiptView(receiptCtx(c), c.req.param('id')) }));
  r.post('/pub/receipts/:id/forget', async (c) =>
    c.json({ data: await forgetContributor(receiptCtx(c), c.req.param('id')) }),
  );
  r.get('/pub/verify/:code', async (c) => c.json({ data: await verifyCode(receiptCtx(c), c.req.param('code')) }));

  return r;
}
