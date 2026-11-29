/** "Report this drive". Several different people must report before a drive is paused; the operator decides after that. */
import { REPORT_WINDOW_MS, shouldHold, type ReportReason } from '../domain/report-hold';
import { auditStmt } from '../lib/audit';
import { ApiError } from '../lib/http';
import { countSince, hitStmt, LIMITS } from '../lib/ratelimit';
import type { DriveRow } from '../types';
import type { DriveCtx } from './drives';

export async function reportDrive(
  ctx: DriveCtx,
  drive: DriveRow,
  reason: ReportReason,
  note: string | null,
): Promise<{ held: boolean }> {
  const { db } = ctx;
  const now = ctx.now();
  const { windowMs, max } = LIMITS.reportsPerAddress;
  const recent = await countSince(db, `report:${ctx.ipHash}`, now - windowMs);
  if (recent.count >= max)
    throw new ApiError(
      429,
      'rate_limited',
      'You have sent several reports. Wait a while before sending another.',
      undefined,
      Math.max(1, Math.ceil(((recent.oldest ?? now) + windowMs - now) / 1000)),
    );
  // One report per address per drive: a second one from the same address changes nothing.
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO reports (drive_id, reason, note, reporter_hash, created_at) VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(drive.id, reason, note, ctx.ipHash, now),
    hitStmt(db, `report:${ctx.ipHash}`, now),
  ]);
  const row = await db
    .prepare(
      `SELECT COUNT(DISTINCT reporter_hash) AS n FROM reports WHERE drive_id = ? AND reviewed = 0 AND created_at >= ?`,
    )
    .bind(drive.id, now - REPORT_WINDOW_MS)
    .first<{ n: number }>();
  const hold = shouldHold(row?.n ?? 0);
  if (hold && drive.held === 0) {
    await db.batch([
      db.prepare('UPDATE drives SET held = 1 WHERE id = ? AND held = 0').bind(drive.id),
      auditStmt(db, now, {
        driveId: drive.id,
        actorId: null,
        action: 'drive_held',
        subject: drive.id,
        detail: { reports: row?.n ?? 0 },
      }),
    ]);
  }
  return { held: hold };
}
