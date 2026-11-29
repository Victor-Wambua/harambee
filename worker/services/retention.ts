/**
 * Data retention, run by the cron job. Personal data is cleared on a schedule; the money records themselves (payments,
 * ledger entries, receipts) stay.
 *   - the encrypted copy of a number on a payment: gone as soon as it settles, and in any case after 2 hours (it exists
 *     only so a lost create can be re-sent);
 *   - the keyed number hash on a payment: 24 hours (per-number limit and the one-open-prompt guard);
 *   - every number copy (hash and masked) on pledges and payments of a drive: 30 days after the drive closes. Names that
 *     a contributor chose to show stay on the public ledger until they ask for removal (the pledge or receipt page).
 */
const HOUR = 3_600_000;
export const PHONE_ENC_TTL_MS = 2 * HOUR;
export const PHONE_HASH_TTL_MS = 24 * HOUR;
export const AFTER_CLOSE_TTL_MS = 30 * 24 * HOUR;

export async function runRetention(db: D1Database, now: number): Promise<void> {
  const closedBefore = now - AFTER_CLOSE_TTL_MS;
  await db.batch([
    db.prepare('DELETE FROM rate_limits WHERE at < ?').bind(now - 24 * HOUR),
    db.prepare('DELETE FROM sessions WHERE expires_at < ? OR revoked_at < ?').bind(now - 24 * HOUR, now - 24 * HOUR),
    db
      .prepare(
        `UPDATE contributions SET phone_enc = NULL WHERE phone_enc IS NOT NULL AND (status NOT IN ('requesting', 'pending') OR created_at < ?)`,
      )
      .bind(now - PHONE_ENC_TTL_MS),
    db
      .prepare(
        `UPDATE contributions SET phone_hash = NULL WHERE phone_hash IS NOT NULL AND status NOT IN ('requesting', 'pending') AND created_at < ?`,
      )
      .bind(now - PHONE_HASH_TTL_MS),
    db
      .prepare(
        `UPDATE contributions SET phone_hash = NULL, phone_masked = NULL
         WHERE (phone_hash IS NOT NULL OR phone_masked IS NOT NULL) AND drive_id IN (SELECT id FROM drives WHERE status = 'closed' AND closed_at < ?)`,
      )
      .bind(closedBefore),
    db
      .prepare(
        `UPDATE pledges SET phone_hash = NULL, phone_masked = NULL
         WHERE (phone_hash IS NOT NULL OR phone_masked IS NOT NULL) AND drive_id IN (SELECT id FROM drives WHERE status = 'closed' AND closed_at < ?)`,
      )
      .bind(closedBefore),
  ]);
}
