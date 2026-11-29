/**
 * Contributions: starting a payment for a drive, following it at the gateway, and settling it.
 *
 * Four rules shape this file (each has tests, see docs/THREATS.md):
 *  1. The contribution row and its gateway Idempotency-Key are written in ONE D1 batch before the gateway is called. A
 *     double tap, a reload or a retried request can only find that row.
 *  2. A contribution is `succeeded`, posted to the ledger and given a receipt only when the gateway says `succeeded`. A
 *     gateway success that disagrees with what was asked for (amount, reference) goes to `needs_review`. `needs_review`
 *     is never moved to `succeeded` by this code.
 *  3. Whether a success is posted is decided inside the same SQL statement that records it: a success after the drive
 *     closed is stored but NOT posted (the ledger refuses entries on a closed drive) and is flagged for the committee.
 *  4. When the gateway gives no clear answer to a create, the create is re-sent with the same key and body. After the
 *     window the payment is `needs_review` (outcome unknown), never "failed" and never re-sent again.
 */
import { checkWholeKes, GATEWAY_MAX_KES, SANDBOX_CHARGE_KES } from '../../shared/money';
import { maskPhone, normalisePhone } from '../../shared/phone';
import { nairobiDate } from '../../shared/time';
import { cleanName } from '../domain/drive-rules';
import { base32, codeFromProof, isSignedId, newSignedId, receiptProof } from '../domain/ids';
import { daysLeft } from '../domain/ledger';
import {
  acceptsPatch,
  mergeFlags,
  OPEN,
  parseFlags,
  patchFromResponse,
  type PaymentPatch,
  type PaymentStatus,
} from '../domain/payment-state';
import type { Config } from '../env';
import { MOCK_SCENARIOS, STUB_ONLY_SCENARIOS, type GatewayClient, type GatewayResponse } from '../gateway/types';
import { auditStmt } from '../lib/audit';
import {
  canonicalJson,
  decryptText,
  encryptText,
  hashPhone,
  hmacHex,
  randomBytes,
  randomId,
  sha256Hex,
} from '../lib/crypto';
import { dbRule } from '../lib/dberr';
import { ApiError } from '../lib/http';
import { countSince, hitStmt, LIMITS } from '../lib/ratelimit';
import type { DriveRow, MemberRow } from '../types';
import { intake } from './drives';
import { getPledge } from './pledges';
import { getDrive } from './state';

export interface ContributionRow {
  id: string;
  drive_id: string;
  pledge_id: string | null;
  reference: string;
  checkout_key: string;
  request_hash: string;
  idempotency_key: string;
  amount: number;
  list_amount: number;
  name: string | null;
  show_name: number;
  contributor_code: string | null;
  phone_hash: string | null;
  phone_masked: string | null;
  phone_enc: string | null;
  scenario: string | null;
  status: PaymentStatus;
  confirming: number;
  reason: string | null;
  result_desc: string | null;
  flags: string;
  gateway_payment_id: string | null;
  mpesa_receipt: string | null;
  counted: number;
  resolution: 'recorded' | 'not_received' | 'acknowledged' | null;
  resolution_note: string | null;
  resolved_by: string | null;
  resolved_at: number | null;
  expires_at: number | null;
  last_checked_at: number;
  send_failures: number;
  version: number;
  apply_token: string | null;
  created_at: number;
  updated_at: number;
  settled_at: number | null;
}

export interface PayCtx {
  db: D1Database;
  cfg: Config;
  gateway: GatewayClient;
  now: () => number;
  ipHash: string;
}

/** How often a status poll may ask the gateway about one payment (the gateway suggests about once a second). */
export const POLL_MIN_INTERVAL_MS = 1000;
/** After the deadline, ask the gateway to run its STK Query now (it limits this to once per 5 s). */
const REFRESH_AFTER_DEADLINE_MS = 3000;
/** Extra time on top of the gateway's window before an unanswered create is given up. */
export const UNREACHABLE_MARGIN_MS = 30_000;
/** How long a timed-out payment keeps being checked for a late result. */
export const LATE_WATCH_MS = 30 * 60_000;

export function giveUpAfterMs(cfg: Config): number {
  return cfg.gatewayWindowMs + UNREACHABLE_MARGIN_MS;
}

/** Wait before the next re-send of an unanswered create: 2 s, 4 s, 8 s, then every 15 s. */
export function resendBackoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(2000 * 2 ** (failures - 1), 15_000);
}

export const isContributionId = (id: string): boolean => /^con_[0-9a-f]{24}$/.test(id);

export async function getContribution(db: D1Database, id: string): Promise<ContributionRow | null> {
  return db.prepare('SELECT * FROM contributions WHERE id = ?').bind(id).first<ContributionRow>();
}

export interface StartInput {
  checkout_key: string;
  phone: unknown;
  amount?: unknown;
  pledge_id?: unknown;
  name?: unknown;
  show_name?: unknown;
  scenario?: string;
  sandbox_ack?: boolean;
}

const newReference = (): string => `HB${base32(randomBytes(7), 10).toUpperCase()}`;

export function refuseIntake(reason: string | null): ApiError {
  if (reason === 'closed')
    return new ApiError(409, 'drive_closed', 'This drive is closed. It no longer takes payments.');
  return new ApiError(
    409,
    'drive_held',
    'This drive is paused while it is checked. It is not taking pledges or payments.',
  );
}

/** A short keyed code that stands for "the same contributor" in the public ledger, with no phone digits in it. */
export async function contributorCode(dataSecret: string, driveId: string, phoneHash: string): Promise<string> {
  return `C-${(await hmacHex(dataSecret, `contributor:v1:${driveId}:${phoneHash}`)).slice(0, 5).toUpperCase()}`;
}

/** Starts a payment for a drive. Returns the stored contribution and whether this call created it. */
export async function startContribution(
  ctx: PayCtx,
  drive: DriveRow,
  input: StartInput,
): Promise<{ contribution: ContributionRow; created: boolean }> {
  const { db, cfg } = ctx;
  const sandbox = cfg.gatewayKind === 'sandbox';

  const phone = typeof input.phone === 'string' ? normalisePhone(input.phone) : null;
  if (!phone)
    throw new ApiError(
      422,
      'validation_error',
      'Enter a Safaricom number: 07XXXXXXXX, 01XXXXXXXX or 2547XXXXXXXX.',
      'phone',
    );
  const asked = checkWholeKes(input.amount, 1, GATEWAY_MAX_KES);
  if (!asked.ok) {
    const message =
      asked.reason === 'too_large'
        ? `One payment can be at most KES ${GATEWAY_MAX_KES.toLocaleString('en-KE')}. Pay in parts.`
        : asked.reason === 'too_small'
          ? 'Enter at least KES 1.'
          : 'Enter the amount in whole shillings, digits only.';
    throw new ApiError(422, 'validation_error', message, 'amount');
  }
  // In the sandbox environment the charge is always a flat KES 1 test, whatever was entered.
  const charge = sandbox ? SANDBOX_CHARGE_KES : asked.amount;

  let scenario: string | null = null;
  if (input.scenario) {
    const allowed: readonly string[] = cfg.localGateway ? [...MOCK_SCENARIOS, ...STUB_ONLY_SCENARIOS] : MOCK_SCENARIOS;
    if (!cfg.demoMode || cfg.gatewayKind !== 'mock' || !allowed.includes(input.scenario))
      throw new ApiError(422, 'validation_error', 'Scenarios are only available in demo mode.', 'scenario');
    scenario = input.scenario;
  }

  const name = cleanName(input.name);
  const showName = input.show_name === true;
  if (showName && !name)
    throw new ApiError(422, 'validation_error', 'Enter a name to show it, or choose Anonymous.', 'name');

  let pledgeId: string | null = null;
  if (input.pledge_id !== undefined && input.pledge_id !== null && input.pledge_id !== '') {
    const pid = input.pledge_id;
    const p =
      typeof pid === 'string' && (await isSignedId(cfg.signingSecret, 'pledge', pid)) ? await getPledge(db, pid) : null;
    if (!p || p.drive_id !== drive.id || p.status !== 'active')
      throw new ApiError(422, 'validation_error', 'That pledge was not found on this drive.', 'pledge_id');
    pledgeId = p.id;
  }

  const phoneHash = await hashPhone(cfg.dataSecret, phone);
  const requestHash = await sha256Hex(
    canonicalJson({ charge, list: asked.amount, phoneHash, scenario, pledgeId, name, showName }),
  );

  const existing = await db
    .prepare('SELECT * FROM contributions WHERE drive_id = ? AND checkout_key = ?')
    .bind(drive.id, input.checkout_key)
    .first<ContributionRow>();
  if (existing) return replay(ctx, existing, requestHash);

  if (sandbox && input.sandbox_ack !== true)
    throw new ApiError(
      422,
      'ack_required',
      'Confirm that you understand this sends a real prompt before continuing.',
      'sandbox_ack',
    );

  const now = ctx.now();
  const fresh = (await getDrive(db, drive.id)) ?? drive;
  const open = intake(fresh, daysLeft(fresh.deadline, nairobiDate(now)));
  if (!open.payments) throw refuseIntake(open.reason);
  await assertPaymentRate(ctx, drive.id, phoneHash);

  const id = `con_${randomId('x', 12).slice(2)}`;
  const idemKey = crypto.randomUUID();
  const phoneEnc = await encryptText(cfg.dataSecret, phone, `con:${id}`);
  const code = await contributorCode(cfg.dataSecret, drive.id, phoneHash);

  let results: D1Result[];
  try {
    results = await db.batch([
      db
        .prepare(
          `INSERT INTO contributions (id, drive_id, pledge_id, reference, checkout_key, request_hash, idempotency_key, amount,
             list_amount, name, show_name, contributor_code, phone_hash, phone_masked, phone_enc, scenario, status,
             created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requesting', ?, ?
           WHERE NOT EXISTS
             (SELECT 1 FROM contributions o WHERE o.drive_id = ? AND o.phone_hash = ? AND o.status IN ('requesting', 'pending'))`,
        )
        .bind(
          id,
          drive.id,
          pledgeId,
          newReference(),
          input.checkout_key,
          requestHash,
          idemKey,
          charge,
          asked.amount,
          name,
          showName ? 1 : 0,
          code,
          phoneHash,
          maskPhone(phone),
          phoneEnc,
          scenario,
          now,
          now,
          drive.id,
          phoneHash,
        ),
      hitStmt(db, `pay-address:${ctx.ipHash}`, now),
      hitStmt(db, `pay-drive:${drive.id}`, now),
      hitStmt(db, `pay-phone:${phoneHash}`, now),
      auditStmt(
        db,
        now,
        {
          driveId: drive.id,
          actorId: null,
          action: 'contribution_created',
          subject: id,
          detail: { amount: charge, ...(pledgeId ? { pledge: pledgeId } : {}), ...(scenario ? { scenario } : {}) },
          ipHash: ctx.ipHash,
        },
        { sql: 'EXISTS (SELECT 1 FROM contributions WHERE id = ?)', args: [id] },
      ),
    ]);
  } catch (e) {
    // Lost a race with the same checkout key: the other request's payment stands.
    const raced = await db
      .prepare('SELECT * FROM contributions WHERE drive_id = ? AND checkout_key = ?')
      .bind(drive.id, input.checkout_key)
      .first<ContributionRow>();
    if (raced) return replay(ctx, raced, requestHash);
    if (dbRule(e) === 'drive_closed') throw refuseIntake('closed');
    throw e;
  }
  if ((results[0]?.meta.changes ?? 0) === 0) {
    const raced = await db
      .prepare('SELECT * FROM contributions WHERE drive_id = ? AND checkout_key = ?')
      .bind(drive.id, input.checkout_key)
      .first<ContributionRow>();
    if (raced) return replay(ctx, raced, requestHash);
    throw new ApiError(409, 'payment_open', 'A payment request from this number is already waiting on your phone.');
  }
  const contribution = (await getContribution(db, id))!;
  await sendCreate(ctx, contribution, phone);
  return { contribution: (await getContribution(db, id))!, created: true };
}

async function replay(
  ctx: PayCtx,
  c: ContributionRow,
  requestHash: string,
): Promise<{ contribution: ContributionRow; created: boolean }> {
  if (c.request_hash !== requestHash)
    throw new ApiError(
      409,
      'idempotency_conflict',
      'This payment was already started with a different number or amount. Start again.',
    );
  return { contribution: await progressContribution(ctx, c), created: false };
}

async function assertPaymentRate(ctx: PayCtx, driveId: string, phoneHash: string): Promise<void> {
  const now = ctx.now();
  const checks: [string, { max: number; windowMs: number }, string][] = [
    [`pay-drive:${driveId}`, LIMITS.paymentsPerDrive, 'Too many payment attempts on this drive. Wait a few minutes.'],
    [
      `pay-phone:${phoneHash}`,
      LIMITS.paymentsPerPhone,
      'Too many payment requests to this number. Wait a few minutes.',
    ],
    [
      `pay-address:${ctx.ipHash}`,
      LIMITS.paymentsPerAddress,
      'Too many payment attempts from this connection. Wait a few minutes.',
    ],
  ];
  const counts = await Promise.all(checks.map(([bucket, l]) => countSince(ctx.db, bucket, now - l.windowMs)));
  for (const [i, [, l, message]] of checks.entries()) {
    const c = counts[i]!;
    if (c.count >= l.max)
      throw new ApiError(
        429,
        'rate_limited',
        message,
        undefined,
        Math.max(1, Math.ceil(((c.oldest ?? now) + l.windowMs - now) / 1000)),
      );
  }
}

function createBody(c: ContributionRow, phone: string, description: string) {
  return {
    amount: c.amount,
    phone,
    reference: c.reference,
    description,
    ...(c.scenario ? { scenario: c.scenario } : {}),
  };
}

/** The gateway's `description` for a prompt: the drive's title, so the person sees what they are giving to. */
async function describe(ctx: PayCtx, driveId: string): Promise<string> {
  const d = await ctx.db.prepare('SELECT title FROM drives WHERE id = ?').bind(driveId).first<{ title: string }>();
  return (d?.title ?? 'Harambee').slice(0, 60);
}

/** Sends (or re-sends, with the same Idempotency-Key and body) the create request for a payment. */
async function sendCreate(ctx: PayCtx, c: ContributionRow, phone: string): Promise<void> {
  await ctx.db.prepare('UPDATE contributions SET last_checked_at = ? WHERE id = ?').bind(ctx.now(), c.id).run();
  const res = await ctx.gateway.createPayment(createBody(c, phone, await describe(ctx, c.drive_id)), c.idempotency_key);
  if (res.kind === 'unavailable') await noteUnclearAnswer(ctx, c.id);
  await applyResponse(ctx, c.id, res);
}

/** Records that a create request got no clear answer, for the back-off. The outcome is unknown, never a failure. */
async function noteUnclearAnswer(ctx: PayCtx, id: string): Promise<void> {
  await ctx.db
    .prepare('UPDATE contributions SET send_failures = send_failures + 1, last_checked_at = ? WHERE id = ?')
    .bind(ctx.now(), id)
    .run();
}

/**
 * The create got no clear answer for the whole window plus margin. We cannot know whether a prompt was sent, so the
 * payment needs a person. It is never shown as failed or as not charged, and nothing is re-sent after this.
 */
async function giveUpOnCreate(ctx: PayCtx, c: ContributionRow): Promise<void> {
  const { db } = ctx;
  const now = ctx.now();
  const token = randomId('tok', 8);
  const flags = mergeFlags(parseFlags(c.flags), ['gateway_unreachable']);
  await db.batch([
    db
      .prepare(
        `UPDATE contributions SET status = 'needs_review', confirming = 0, flags = ?, reason = 'gateway_unreachable',
           phone_enc = NULL, settled_at = ?, version = version + 1, updated_at = ?, apply_token = ?
         WHERE id = ? AND version = ? AND status = 'requesting'`,
      )
      .bind(JSON.stringify(flags), now, now, token, c.id, c.version),
    auditStmt(
      db,
      now,
      {
        driveId: c.drive_id,
        actorId: null,
        action: 'contribution_status',
        subject: c.id,
        detail: {
          from: 'requesting',
          to: 'needs_review',
          reason: 'gateway_unreachable',
          unclear_answers: c.send_failures,
        },
      },
      { sql: 'EXISTS (SELECT 1 FROM contributions WHERE id = ? AND apply_token = ?)', args: [c.id, token] },
    ),
  ]);
}

const APPLIED = 'EXISTS (SELECT 1 FROM contributions WHERE id = ? AND apply_token = ?)';

/** Applies a gateway answer to a contribution. Safe to call repeatedly with the same answer. */
export async function applyResponse(ctx: PayCtx, id: string, res: GatewayResponse): Promise<void> {
  const c = await getContribution(ctx.db, id);
  if (!c) return;
  const patch = patchFromResponse(res, { amount: c.amount, reference: c.reference });
  if (!patch) return; // No usable answer: the outcome is unknown, so nothing changes. The next poll asks again.
  await applyPatch(ctx, id, patch);
}

async function applyPatch(ctx: PayCtx, id: string, patch: PaymentPatch, tries = 0): Promise<void> {
  const { db } = ctx;
  const now = ctx.now();
  const c = await getContribution(db, id);
  if (!c || c.status === 'succeeded') return;
  if (!acceptsPatch(c.status, patch.status)) return;

  const oldFlags = parseFlags(c.flags);
  const flags = mergeFlags(oldFlags, patch.flags);
  const confirming = patch.status === 'pending' && patch.confirming ? 1 : 0;
  const statusChanged = c.status !== patch.status;
  const unchanged =
    !statusChanged &&
    confirming === c.confirming &&
    flags.length === oldFlags.length &&
    (patch.gatewayPaymentId === null || patch.gatewayPaymentId === c.gateway_payment_id) &&
    (patch.expiresAt === null || patch.expiresAt === c.expires_at);
  if (unchanged) return;

  const token = randomId('tok', 8);
  if (patch.status === 'succeeded') {
    await settleSuccess(ctx, c, patch, flags, token, tries);
    return;
  }

  const open = OPEN.includes(patch.status);
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE contributions SET status = ?, confirming = ?, reason = COALESCE(?, reason), result_desc = ?, flags = ?,
           gateway_payment_id = COALESCE(?, gateway_payment_id), expires_at = COALESCE(?, expires_at),
           settled_at = CASE WHEN ? THEN ? ELSE settled_at END, phone_enc = CASE WHEN ? THEN phone_enc ELSE NULL END,
           version = version + 1, updated_at = ?, apply_token = ?
         WHERE id = ? AND version = ?`,
      )
      .bind(
        patch.status,
        confirming,
        patch.reason,
        patch.resultDesc,
        JSON.stringify(flags),
        patch.gatewayPaymentId,
        patch.expiresAt,
        statusChanged && !open ? 1 : 0,
        now,
        open ? 1 : 0,
        now,
        token,
        c.id,
        c.version,
      ),
  ];
  if (statusChanged) {
    stmts.push(
      auditStmt(
        db,
        now,
        {
          driveId: c.drive_id,
          actorId: null,
          action: 'contribution_status',
          subject: c.id,
          detail: {
            from: c.status,
            to: patch.status,
            ...(patch.flags.length ? { flags: patch.flags } : {}),
            ...(patch.reason ? { reason: patch.reason } : {}),
          },
        },
        { sql: APPLIED, args: [c.id, token] },
      ),
    );
  }
  const results = await db.batch(stmts);
  if ((results[0]?.meta.changes ?? 0) === 0 && tries < 2) await applyPatch(ctx, id, patch, tries + 1); // changed under us: recompute
}

/**
 * Records a verified success. One transaction: the payment becomes succeeded; whether it is posted to the ledger is
 * decided against the drive's state in that same statement; only a posted success gets a receipt. The same M-Pesa
 * receipt can be posted once (unique index): a second payment carrying the same receipt goes to a person.
 */
async function settleSuccess(
  ctx: PayCtx,
  c: ContributionRow,
  patch: PaymentPatch,
  flags: string[],
  token: string,
  tries: number,
): Promise<void> {
  const { db, cfg } = ctx;
  const now = ctx.now();
  const receiptId = await newSignedId(cfg.signingSecret, 'receipt');
  const drive = await db.prepare('SELECT title FROM drives WHERE id = ?').bind(c.drive_id).first<{ title: string }>();
  const proof = await receiptProof(cfg.signingSecret, {
    id: receiptId,
    contributionId: c.id,
    driveId: c.drive_id,
    amount: c.amount,
    mpesaReceipt: patch.receipt ?? '',
    paidAt: now,
  });
  const counted = 'EXISTS (SELECT 1 FROM contributions WHERE id = ? AND apply_token = ? AND counted = 1)';
  const notCounted = 'EXISTS (SELECT 1 FROM contributions WHERE id = ? AND apply_token = ? AND counted = 0)';

  let results: D1Result[];
  try {
    results = await db.batch([
      db
        .prepare(
          `UPDATE contributions SET status = 'succeeded', confirming = 0, mpesa_receipt = ?, result_desc = ?, flags = ?,
             gateway_payment_id = COALESCE(?, gateway_payment_id), settled_at = ?, phone_enc = NULL,
             counted = CASE WHEN (SELECT status FROM drives WHERE id = contributions.drive_id) = 'open' THEN 1 ELSE 0 END,
             version = version + 1, updated_at = ?, apply_token = ?
           WHERE id = ? AND version = ? AND status <> 'succeeded'`,
        )
        .bind(
          patch.receipt,
          patch.resultDesc,
          JSON.stringify(flags),
          patch.gatewayPaymentId,
          now,
          now,
          token,
          c.id,
          c.version,
        ),
      // A success that was not posted is flagged for the committee: it arrived after the drive closed.
      db
        .prepare(
          `UPDATE contributions SET flags = json_insert(flags, '$[#]', 'after_close') WHERE id = ? AND apply_token = ? AND counted = 0`,
        )
        .bind(c.id, token),
      db
        .prepare(
          `INSERT INTO ledger_entries (drive_id, kind, debit_account, credit_account, amount, source_type, source_id, at)
           SELECT drive_id, 'mpesa_in', 'pot', 'in:mpesa', amount, 'contribution', id, ?
           FROM contributions WHERE id = ? AND apply_token = ? AND counted = 1`,
        )
        .bind(now, c.id, token),
      db
        .prepare(
          `INSERT INTO receipts (id, contribution_id, drive_id, code, drive_title, amount, mpesa_receipt, paid_at, proof)
           SELECT ?, c.id, c.drive_id, ?, ?, c.amount, c.mpesa_receipt, ?, ?
           FROM contributions c WHERE c.id = ? AND c.apply_token = ? AND c.counted = 1`,
        )
        .bind(receiptId, codeFromProof(proof), drive?.title ?? '', now, proof, c.id, token),
      auditStmt(
        db,
        now,
        {
          driveId: c.drive_id,
          actorId: null,
          action: 'contribution_posted',
          subject: c.id,
          detail: { amount: c.amount },
        },
        { sql: counted, args: [c.id, token] },
      ),
      auditStmt(
        db,
        now,
        {
          driveId: c.drive_id,
          actorId: null,
          action: 'contribution_not_posted',
          subject: c.id,
          detail: { amount: c.amount, why: 'after_close' },
        },
        { sql: notCounted, args: [c.id, token] },
      ),
    ]);
  } catch (e) {
    if (dbRule(e) === 'unique' && tries < 2) {
      // The same M-Pesa receipt or gateway payment is already posted for another payment: a person must look.
      await applyPatch(
        ctx,
        c.id,
        { ...patch, status: 'needs_review', receipt: null, flags: [...patch.flags, 'duplicate_receipt'] },
        tries + 1,
      );
      return;
    }
    throw e;
  }
  if ((results[0]?.meta.changes ?? 0) === 0 && tries < 2) await applyPatch(ctx, c.id, { ...patch }, tries + 1);
}

/**
 * Brings a contribution up to date with the gateway if it is still open (or timed out recently and a late result may
 * arrive). Called by status polls (at most once a second per payment) and by the cron job.
 */
export async function progressContribution(
  ctx: PayCtx,
  c: ContributionRow,
  minIntervalMs = POLL_MIN_INTERVAL_MS,
  opts: { skipBackoff?: boolean } = {},
): Promise<ContributionRow> {
  const open = c.status === 'requesting' || c.status === 'pending';
  const lateCheck = c.status === 'timed_out' && ctx.now() - (c.settled_at ?? 0) < LATE_WATCH_MS;
  if (!open && !lateCheck) return c;
  const now = ctx.now();
  const unanswered = c.status === 'requesting' || !c.gateway_payment_id;
  let waitMs = minIntervalMs;
  if (unanswered) {
    if (now - c.created_at >= giveUpAfterMs(ctx.cfg)) {
      await giveUpOnCreate(ctx, c);
      return (await getContribution(ctx.db, c.id)) ?? c;
    }
    if (!opts.skipBackoff) waitMs = Math.max(waitMs, resendBackoffMs(c.send_failures));
  }
  // Claim the check so concurrent polls do not all call the gateway.
  const claim = await ctx.db
    .prepare(
      'UPDATE contributions SET last_checked_at = ? WHERE id = ? AND last_checked_at = ? AND ? - last_checked_at >= ?',
    )
    .bind(now, c.id, c.last_checked_at, now, waitMs)
    .run();
  if (claim.meta.changes === 0) return (await getContribution(ctx.db, c.id)) ?? c;

  if (unanswered) {
    // The create's outcome is unknown. Re-send it with the same Idempotency-Key and body: the gateway returns the
    // existing payment if it made one, and creates it otherwise. Never a second prompt.
    if (!c.phone_enc) return c;
    const phone = await decryptText(ctx.cfg.dataSecret, c.phone_enc, `con:${c.id}`);
    const res = await ctx.gateway.createPayment(
      createBody(c, phone, await describe(ctx, c.drive_id)),
      c.idempotency_key,
    );
    // A 429 on a re-send says nothing about the original request, which may have created the payment.
    if (res.kind === 'rate_limited') return c;
    if (res.kind === 'unavailable') await noteUnclearAnswer(ctx, c.id);
    await applyResponse(ctx, c.id, res);
    return (await getContribution(ctx.db, c.id)) ?? c;
  }
  const pastDeadline = c.expires_at !== null && now > c.expires_at + REFRESH_AFTER_DEADLINE_MS;
  const res =
    c.status === 'pending' && pastDeadline
      ? await ctx.gateway.refreshPayment(c.gateway_payment_id!)
      : await ctx.gateway.getPayment(c.gateway_payment_id!);
  if (res.kind === 'rate_limited' || res.kind === 'rejected') return c; // keep the last known state
  await applyResponse(ctx, c.id, res);
  return (await getContribution(ctx.db, c.id)) ?? c;
}

/** "Retry now" for a payment whose create the gateway has not clearly answered. Same request, same key. */
export async function resendNow(ctx: PayCtx, c: ContributionRow): Promise<ContributionRow> {
  if (c.status !== 'requesting') return progressContribution(ctx, c);
  return progressContribution(ctx, c, 0, { skipBackoff: true });
}

export type Resolution = 'recorded' | 'not_received' | 'acknowledged';

/**
 * A committee decision on a payment that needs one. Never counts towards the ledger by itself:
 *  - needs_review, `recorded`: the treasurer saw the money in the organiser's own M-Pesa statement. It becomes a cash-style
 *    entry that waits for a DIFFERENT member's approval, exactly like cash.
 *  - needs_review, `not_received`: nothing arrived; the note is kept.
 *  - succeeded but not posted (arrived after the drive closed), `acknowledged`: the committee has seen it.
 */
export async function resolveContribution(
  ctx: PayCtx,
  member: MemberRow,
  drive: DriveRow,
  c: ContributionRow,
  resolution: Resolution,
  note: string,
): Promise<ContributionRow> {
  const { db } = ctx;
  const now = ctx.now();
  const needsReview = c.status === 'needs_review';
  const afterClose = c.status === 'succeeded' && c.counted === 0;
  if (member.role !== 'treasurer')
    throw new ApiError(403, 'forbidden', 'Only the treasurer can deal with a payment under review.');
  if (c.resolution !== null) throw new ApiError(409, 'already_resolved', 'This payment has already been dealt with.');
  if (!(needsReview || afterClose)) throw new ApiError(409, 'not_resolvable', 'This payment does not need a decision.');
  if ((needsReview && resolution === 'acknowledged') || (afterClose && resolution !== 'acknowledged'))
    throw new ApiError(422, 'validation_error', 'That decision does not fit this payment.', 'resolution');
  if (resolution === 'recorded' && drive.status !== 'open')
    throw new ApiError(409, 'drive_closed', 'This drive is closed. It no longer takes entries.');

  const resolved = 'EXISTS (SELECT 1 FROM contributions WHERE id = ? AND resolution = ? AND resolved_at = ?)';
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE contributions SET resolution = ?, resolution_note = ?, resolved_by = ?, resolved_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND resolution IS NULL`,
      )
      .bind(resolution, note, member.id, now, now, c.id),
  ];
  if (resolution === 'recorded') {
    stmts.push(
      db
        .prepare(
          `INSERT INTO cash_entries (id, drive_id, amount, given_by, show_name, pledge_id, source_contribution_id, recorded_by,
             counted_by, note, status, client_key, created_at)
           SELECT ?, c.drive_id, c.amount, COALESCE(c.name, 'Anonymous'), c.show_name, c.pledge_id, c.id, ?, ?, ?, 'proposed', ?, ?
           FROM contributions c WHERE c.id = ? AND c.resolution = 'recorded' AND c.resolved_at = ?`,
        )
        .bind(
          randomId('csh', 12),
          member.id,
          member.id,
          `M-Pesa payment under review: ${note}`.slice(0, 120),
          `from-${c.id}`,
          now,
          c.id,
          now,
        ),
    );
  }
  stmts.push(
    auditStmt(
      db,
      now,
      {
        driveId: c.drive_id,
        actorId: member.user_id,
        action: 'contribution_resolved',
        subject: c.id,
        detail: { resolution, status: c.status, amount: c.amount },
        ipHash: ctx.ipHash,
      },
      { sql: resolved, args: [c.id, resolution, now] },
    ),
  );
  let results: D1Result[];
  try {
    results = await db.batch(stmts);
  } catch (e) {
    if (dbRule(e) === 'drive_closed')
      throw new ApiError(409, 'drive_closed', 'This drive is closed. It no longer takes entries.');
    throw e;
  }
  if ((results[0]?.meta.changes ?? 0) === 0)
    throw new ApiError(409, 'already_resolved', 'This payment has already been dealt with.');
  return (await getContribution(db, c.id))!;
}

/** Validates the note a person must give with a decision. */
export function checkNote(raw: unknown): string {
  const t = typeof raw === 'string' ? raw.trim() : '';
  if (t.length < 3 || t.length > 100)
    throw new ApiError(422, 'validation_error', 'Add a short note (3 to 100 characters).', 'note');
  return t;
}
