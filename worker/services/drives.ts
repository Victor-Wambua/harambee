/** Creating drives and showing them: the public page, the home list, and the committee's own list. */
import { committeeProblem, type Role } from '../domain/approval';
import { validateDrive } from '../domain/drive-rules';
import { newSignedId, isSignedId } from '../domain/ids';
import { barPercent } from '../domain/ledger';
import { nairobiDate } from '../../shared/time';
import type { Config } from '../env';
import { auditStmt } from '../lib/audit';
import { randomId } from '../lib/crypto';
import { ApiError } from '../lib/http';
import { countSince, hitStmt, LIMITS } from '../lib/ratelimit';
import type { Auth, DriveRow, UserRow } from '../types';
import { committeeOf, driveState, getDrive } from './state';

export interface DriveCtx {
  db: D1Database;
  cfg: Config;
  now: () => number;
  ipHash: string;
}

const iso = (ms: number) => new Date(ms).toISOString();

export async function loadPublicDrive(ctx: DriveCtx, id: string): Promise<DriveRow> {
  if (!(await isSignedId(ctx.cfg.signingSecret, 'drive', id))) throw new ApiError(404, 'not_found', 'No such drive.');
  const drive = await getDrive(ctx.db, id);
  if (!drive) throw new ApiError(404, 'not_found', 'No such drive.');
  return drive;
}

/** Whether new pledges and payments are being taken, and if not why. */
export function intake(
  drive: DriveRow,
  daysLeft: number,
): { pledges: boolean; payments: boolean; reason: string | null } {
  if (drive.status === 'closed') return { pledges: false, payments: false, reason: 'closed' };
  if (drive.held === 1) return { pledges: false, payments: false, reason: 'held' };
  if (daysLeft < 0) return { pledges: false, payments: true, reason: 'deadline_passed' };
  return { pledges: true, payments: true, reason: null };
}

export async function createDrive(
  ctx: DriveCtx,
  auth: Auth,
  clientKey: string,
  raw: Record<string, unknown>,
): Promise<{ drive: DriveRow; created: boolean }> {
  const { db, cfg } = ctx;
  const existing = await db
    .prepare('SELECT * FROM drives WHERE created_by = ? AND client_key = ?')
    .bind(auth.user.id, clientKey)
    .first<DriveRow>();
  if (existing) return { drive: existing, created: false };

  const now = ctx.now();
  const { windowMs, max } = LIMITS.drivesPerUser;
  const recent = await countSince(db, `drive:${auth.user.id}`, now - windowMs);
  if (recent.count >= max)
    throw new ApiError(
      429,
      'rate_limited',
      'You have started several drives recently. Wait a while before starting another.',
      undefined,
      Math.max(1, Math.ceil(((recent.oldest ?? now) + windowMs - now) / 1000)),
    );

  const v = validateDrive(raw, nairobiDate(now));
  if (!v.ok) throw new ApiError(422, 'validation_error', v.problem.message, v.problem.field);
  const committee = (raw.committee ?? {}) as Partial<Record<Role, string>>;
  const problem = committeeProblem(committee);
  if (problem) throw new ApiError(422, 'validation_error', problem.message, `committee.${problem.field}`);
  if (committee.chair !== auth.user.id)
    throw new ApiError(422, 'validation_error', 'You start the drive as its chair.', 'committee.chair');
  const ids = [committee.chair, committee.treasurer, committee.secretary, committee.signatory] as string[];
  const found = await db
    .prepare(`SELECT id FROM users WHERE active = 1 AND id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids)
    .all<{ id: string }>();
  if (found.results.length !== 4)
    throw new ApiError(422, 'validation_error', 'Choose people from the list.', 'committee.treasurer');

  const id = await newSignedId(cfg.signingSecret, 'drive');
  const d = v.value;
  const roles: [Role, string][] = [
    ['chair', committee.chair!],
    ['treasurer', committee.treasurer!],
    ['secretary', committee.secretary!],
    ['signatory', committee.signatory!],
  ];
  await db.batch([
    db
      .prepare(
        `INSERT INTO drives (id, title, purpose, occasion, target, deadline, payout_kind, payout_label, status, held, listed,
           created_by, client_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', 0, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        d.title,
        d.purpose,
        d.occasion,
        d.target,
        d.deadline,
        d.payoutKind,
        d.payoutLabel,
        cfg.demoMode ? 1 : 0,
        auth.user.id,
        clientKey,
        now,
      ),
    ...roles.map(([role, userId]) =>
      db
        .prepare('INSERT INTO committee_members (id, drive_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(randomId('mem', 8), id, userId, role, now),
    ),
    hitStmt(db, `drive:${auth.user.id}`, now),
    auditStmt(db, now, {
      driveId: id,
      actorId: auth.user.id,
      action: 'drive_created',
      subject: id,
      detail: { target: d.target, deadline: d.deadline },
      ipHash: ctx.ipHash,
    }),
  ]);
  return { drive: (await getDrive(db, id))!, created: true };
}

/** What anyone with the link sees. Pledgers' and contributors' numbers never appear; names only where chosen. */
export async function publicDriveView(ctx: DriveCtx, drive: DriveRow) {
  const { db } = ctx;
  const [state, committee] = await Promise.all([driveState(db, drive, ctx.now()), committeeOf(db, drive.id)]);
  const m = state.money;
  const open = intake(drive, m.daysLeft);
  const recent = state.ledger
    .filter((e) => e.kind === 'mpesa_in' || e.kind === 'cash_in')
    .slice(-8)
    .reverse()
    .map((e) => ({
      amount: e.amount,
      who: e.who ?? 'Anonymous',
      at: iso(e.at),
      via: e.kind === 'mpesa_in' ? 'mpesa' : 'cash',
    }));
  const afterClose = await db
    .prepare(`SELECT COUNT(*) AS n FROM contributions WHERE drive_id = ? AND status = 'succeeded' AND counted = 0`)
    .bind(drive.id)
    .first<{ n: number }>();
  return {
    id: drive.id,
    title: drive.title,
    purpose: drive.purpose,
    occasion: drive.occasion,
    target: drive.target,
    deadline: drive.deadline,
    days_left: m.daysLeft,
    status: drive.status,
    held: drive.held === 1,
    verified_organiser: false,
    payout: { kind: drive.payout_kind, label: drive.payout_label },
    committee: committee.map((c) => ({ name: c.name, role: c.role })),
    raised: m.raised,
    pledged: m.pledged,
    outstanding: m.outstanding,
    pledge_count: m.pledgeCount,
    spent: m.spent,
    balance: m.balance,
    percent: barPercent(m.raised, drive.target),
    recent,
    accepts: { pledges: open.pledges, payments: open.payments, reason: open.reason },
    after_close_payments: afterClose?.n ?? 0,
  };
}

/** The drives shown on the demo home page. Real deployments list nothing: people reach a drive by its link. */
export async function listedDrives(ctx: DriveCtx) {
  const rows = await ctx.db
    .prepare(`SELECT * FROM drives WHERE listed = 1 ORDER BY (status = 'open') DESC, created_at DESC LIMIT 12`)
    .all<DriveRow>();
  const out = [];
  for (const d of rows.results) {
    const s = await driveState(ctx.db, d, ctx.now());
    out.push({
      id: d.id,
      title: d.title,
      status: d.status,
      held: d.held === 1,
      target: d.target,
      raised: s.money.raised,
      percent: barPercent(s.money.raised, d.target),
      days_left: s.money.daysLeft,
    });
  }
  return out;
}

/** The signed-in person's drives, with their seat on each. */
export async function myDrives(db: D1Database, user: UserRow) {
  const r = await db
    .prepare(
      `SELECT d.id, d.title, d.status, d.held, m.role, m.id AS member_id
       FROM committee_members m JOIN drives d ON d.id = m.drive_id
       WHERE m.user_id = ? ORDER BY (d.status = 'open') DESC, d.created_at DESC`,
    )
    .bind(user.id)
    .all<{ id: string; title: string; status: string; held: number; role: Role; member_id: string }>();
  return r.results.map((d) => ({ ...d, held: d.held === 1 }));
}
