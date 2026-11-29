/** Receipts and their verification. A receipt exists only for a posted, gateway-verified payment. */
import { codeFromProof, displayCode, isSignedId, normaliseCode, receiptProof } from '../domain/ids';
import type { Config } from '../env';
import { auditStmt } from '../lib/audit';
import { timingSafeEqual } from '../lib/crypto';
import { ApiError } from '../lib/http';
import { countSince, hitStmt, LIMITS } from '../lib/ratelimit';

interface ReceiptRow {
  id: string;
  contribution_id: string;
  drive_id: string;
  code: string;
  drive_title: string;
  amount: number;
  mpesa_receipt: string;
  paid_at: number;
  proof: string;
}

export interface ReceiptCtx {
  db: D1Database;
  cfg: Config;
  now: () => number;
  ipHash: string;
}

const NOT_FOUND = () => new ApiError(404, 'not_found', 'No such receipt.');
const iso = (ms: number) => new Date(ms).toISOString();

async function intact(cfg: Config, r: ReceiptRow): Promise<boolean> {
  const proof = await receiptProof(cfg.signingSecret, {
    id: r.id,
    contributionId: r.contribution_id,
    driveId: r.drive_id,
    amount: r.amount,
    mpesaReceipt: r.mpesa_receipt,
    paidAt: r.paid_at,
  });
  return timingSafeEqual(proof, r.proof) && codeFromProof(proof) === r.code;
}

/** The contributor's receipt page. The id in the URL is the capability: 80 random bits plus a signature. */
export async function receiptView(ctx: ReceiptCtx, id: string) {
  const { db, cfg } = ctx;
  if (!(await isSignedId(cfg.signingSecret, 'receipt', id))) throw NOT_FOUND();
  const r = await db.prepare('SELECT * FROM receipts WHERE id = ?').bind(id).first<ReceiptRow>();
  if (!r || !(await intact(cfg, r))) throw NOT_FOUND();
  const c = await db
    .prepare('SELECT phone_masked, name, show_name FROM contributions WHERE id = ?')
    .bind(r.contribution_id)
    .first<{ phone_masked: string | null; name: string | null; show_name: number }>();
  return {
    id: r.id,
    code: displayCode(r.code),
    drive_id: r.drive_id,
    drive_title: r.drive_title,
    amount: r.amount,
    mpesa_receipt: r.mpesa_receipt,
    paid_at: iso(r.paid_at),
    phone_masked: c?.phone_masked ?? null,
    name_shown: c?.show_name === 1 ? c.name : null,
  };
}

/**
 * Is this code a genuine receipt? Answers with what a committee needs to decide and nothing about the contributor: no
 * number, not even a masked one, and no name. Every lookup counts against the caller's limit, found or not.
 */
export async function verifyCode(ctx: ReceiptCtx, raw: string) {
  const { db, cfg } = ctx;
  const now = ctx.now();
  const { windowMs, max } = LIMITS.verifyPerAddress;
  const recent = await countSince(db, `verify:${ctx.ipHash}`, now - windowMs);
  if (recent.count >= max)
    throw new ApiError(
      429,
      'rate_limited',
      'Too many checks from this connection. Wait a few minutes.',
      undefined,
      Math.max(1, Math.ceil(((recent.oldest ?? now) + windowMs - now) / 1000)),
    );
  await hitStmt(db, `verify:${ctx.ipHash}`, now).run();
  const code = normaliseCode(raw);
  const r = code ? await db.prepare('SELECT * FROM receipts WHERE code = ?').bind(code).first<ReceiptRow>() : null;
  if (!r || !(await intact(cfg, r)))
    throw new ApiError(404, 'not_found', 'No receipt has that code. Check it and try again.');
  return {
    genuine: true,
    code: displayCode(r.code),
    drive_title: r.drive_title,
    amount: r.amount,
    mpesa_receipt: r.mpesa_receipt,
    paid_at: iso(r.paid_at),
  };
}

/** The contributor erases their number and any name from the payment behind a receipt. The receipt holds neither. */
export async function forgetContributor(ctx: ReceiptCtx, id: string): Promise<{ forgotten: boolean }> {
  const { db, cfg } = ctx;
  if (!(await isSignedId(cfg.signingSecret, 'receipt', id))) throw NOT_FOUND();
  const r = await db.prepare('SELECT * FROM receipts WHERE id = ?').bind(id).first<ReceiptRow>();
  if (!r) throw NOT_FOUND();
  const now = ctx.now();
  const res = await db.batch([
    db
      .prepare(
        `UPDATE contributions SET phone_hash = NULL, phone_masked = NULL, phone_enc = NULL, name = NULL, show_name = 0, updated_at = ?
         WHERE id = ? AND (phone_hash IS NOT NULL OR phone_masked IS NOT NULL OR phone_enc IS NOT NULL OR name IS NOT NULL)`,
      )
      .bind(now, r.contribution_id),
    auditStmt(db, now, {
      driveId: r.drive_id,
      actorId: null,
      action: 'contributor_erased',
      subject: r.contribution_id,
      ipHash: ctx.ipHash,
    }),
  ]);
  return { forgotten: (res[0]?.meta.changes ?? 0) > 0 };
}
