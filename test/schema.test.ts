import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { fund, harness, makeDrive, NOON, paid, proposeSpend } from './helpers';

/** The database refuses what the application code is also written to avoid. These go straight at the tables. */
const db = () => env.DB;
let n = 0;
const uid = (p: string) => `${p}_${String(++n).padStart(6, '0')}${Math.random().toString(16).slice(2, 8)}`;

async function refused(sql: string, ...args: unknown[]): Promise<string> {
  try {
    await db()
      .prepare(sql)
      .bind(...args)
      .run();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return '';
}

const ledgerInsert = (
  driveId: string,
  kind: string,
  debit: string,
  credit: string,
  amount: number,
  sourceType: string,
  sourceId: string,
) =>
  refused(
    `INSERT INTO ledger_entries (drive_id, kind, debit_account, credit_account, amount, source_type, source_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    driveId,
    kind,
    debit,
    credit,
    amount,
    sourceType,
    sourceId,
    NOON,
  );

async function rawCash(driveId: string, recordedBy: string, countedBy: string, amount = 500) {
  const id = uid('csh');
  await db()
    .prepare(
      `INSERT INTO cash_entries (id, drive_id, amount, given_by, recorded_by, counted_by, status, client_key, created_at) VALUES (?, ?, ?, 'Someone', ?, ?, 'proposed', ?, ?)`,
    )
    .bind(id, driveId, amount, recordedBy, countedBy, uid('k'), NOON)
    .run();
  return id;
}

const approve = (driveId: string, type: string, subject: string, member: string, decision = 'approve') =>
  refused(
    `INSERT INTO approvals (drive_id, subject_type, subject_id, approver_member_id, decision, at) VALUES (?, ?, ?, ?, ?, ?)`,
    driveId,
    type,
    subject,
    member,
    decision,
    NOON,
  );

describe('the ledger', () => {
  it('is append-only: no update, no delete', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    const row = await db()
      .prepare('SELECT id FROM ledger_entries WHERE drive_id = ?')
      .bind(d.id)
      .first<{ id: number }>();
    expect(await refused('UPDATE ledger_entries SET amount = 1 WHERE id = ?', row!.id)).toMatch(/append-only/);
    expect(await refused('DELETE FROM ledger_entries WHERE id = ?', row!.id)).toMatch(/append-only/);
  });

  it('refuses an entry that is not a balanced double entry (checked on the account pairs)', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const csh = await rawCash(d.id, d.members.treasurer, d.members.secretary);
    expect(await ledgerInsert(d.id, 'cash_in', 'pot', 'pot', 500, 'cash', csh)).toMatch(/constraint/i);
    expect(await ledgerInsert(d.id, 'cash_in', 'out:payee', 'pot', 500, 'cash', csh)).toMatch(/constraint/i);
    expect(await ledgerInsert(d.id, 'cash_in', 'pot', 'in:cash', 0, 'cash', csh)).toMatch(/constraint/i);
    expect(await ledgerInsert(d.id, 'cash_in', 'pot', 'in:cash', -5, 'cash', csh)).toMatch(/constraint/i);
  });

  it('never lets the pot go negative: a spend larger than the balance is refused by the database', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    expect((await proposeSpend(await d.as('treasurer'), d, { amount: 800 })).status).toBe(201);
    // Approved outside the service on purpose: rows and an approval, then the ledger entry for a bigger amount.
    const dsb = uid('dsb');
    await db()
      .prepare(
        `INSERT INTO disbursements (id, drive_id, amount, payee, purpose, evidence_ref, proposed_by, status, client_key, created_at) VALUES (?, ?, 1500, 'Payee', 'Purpose', 'Ref 1', ?, 'proposed', ?, ?)`,
      )
      .bind(dsb, d.id, d.members.treasurer, uid('k'), NOON)
      .run();
    expect(await approve(d.id, 'disbursement', dsb, d.members.signatory)).toBe('');
    await db()
      .prepare(`UPDATE disbursements SET status = 'approved', decided_at = ? WHERE id = ?`)
      .bind(NOON, dsb)
      .run();
    expect(await ledgerInsert(d.id, 'spend', 'out:payee', 'pot', 1500, 'disbursement', dsb)).toMatch(
      /insufficient_balance/,
    );
  });

  it('refuses cash that was never approved, and an approved entry whose amount was changed', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const csh = await rawCash(d.id, d.members.treasurer, d.members.secretary, 700);
    expect(await ledgerInsert(d.id, 'cash_in', 'pot', 'in:cash', 700, 'cash', csh)).toMatch(/ledger_source_invalid/);
    expect(await approve(d.id, 'cash', csh, d.members.chair)).toBe('');
    await db()
      .prepare(`UPDATE cash_entries SET status = 'approved', decided_at = ? WHERE id = ?`)
      .bind(NOON, csh)
      .run();
    expect(await ledgerInsert(d.id, 'cash_in', 'pot', 'in:cash', 9999, 'cash', csh)).toMatch(/ledger_source_invalid/);
    expect(await ledgerInsert(d.id, 'cash_in', 'pot', 'in:cash', 700, 'cash', csh)).toBe('');
    // Posted once only, whatever the code does.
    expect(await ledgerInsert(d.id, 'cash_in', 'pot', 'in:cash', 700, 'cash', csh)).toMatch(/UNIQUE/);
  });

  it('posts a payment only when the gateway said succeeded and an M-Pesa receipt exists', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const id = uid('con');
    expect(
      await refused(
        `INSERT INTO contributions (id, drive_id, reference, checkout_key, request_hash, idempotency_key, amount, list_amount, status, mpesa_receipt, created_at, updated_at) VALUES (?, ?, ?, ?, 'h', ?, 300, 300, 'pending', 'MOCKABC123', ?, ?)`,
        id,
        d.id,
        uid('R').slice(0, 12),
        uid('k'),
        uid('i'),
        NOON,
        NOON,
      ),
    ).toBe('');
    expect(await ledgerInsert(d.id, 'mpesa_in', 'pot', 'in:mpesa', 300, 'contribution', id)).toMatch(
      /ledger_source_invalid/,
    );
    await db().prepare(`UPDATE contributions SET status = 'needs_review' WHERE id = ?`).bind(id).run();
    expect(await ledgerInsert(d.id, 'mpesa_in', 'pot', 'in:mpesa', 300, 'contribution', id)).toMatch(
      /ledger_source_invalid/,
    );
  });

  it('a payment that never reached the ledger cannot be given a receipt', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const id = uid('con');
    await db()
      .prepare(
        `INSERT INTO contributions (id, drive_id, reference, checkout_key, request_hash, idempotency_key, amount, list_amount, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'h', ?, 300, 300, 'pending', ?, ?)`,
      )
      .bind(id, d.id, uid('R').slice(0, 12), uid('k'), uid('i'), NOON, NOON)
      .run();
    expect(
      await refused(
        `INSERT INTO receipts (id, contribution_id, drive_id, code, drive_title, amount, mpesa_receipt, paid_at, proof) VALUES (?, ?, ?, ?, 'T', 300, 'MOCKX', ?, 'p')`,
        uid('rc'),
        id,
        d.id,
        uid('c').slice(0, 10),
        NOON,
      ),
    ).toMatch(/counted succeeded/);
  });
});

describe('the two-person rule', () => {
  it('refuses the member who recorded the cash, and the member who counted it', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const csh = await rawCash(d.id, d.members.treasurer, d.members.secretary);
    expect(await approve(d.id, 'cash', csh, d.members.treasurer)).toMatch(/approver_is_author/);
    expect(await approve(d.id, 'cash', csh, d.members.secretary)).toMatch(/approver_is_author/);
    expect(await approve(d.id, 'cash', csh, d.members.chair)).toBe('');
  });

  it('refuses the member who proposed the spend or the closing', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const dsb = uid('dsb');
    await db()
      .prepare(
        `INSERT INTO disbursements (id, drive_id, amount, payee, purpose, evidence_ref, proposed_by, client_key, created_at) VALUES (?, ?, 100, 'Payee', 'Purpose', 'Ref 1', ?, ?, ?)`,
      )
      .bind(dsb, d.id, d.members.treasurer, uid('k'), NOON)
      .run();
    expect(await approve(d.id, 'disbursement', dsb, d.members.treasurer)).toMatch(/approver_is_author/);
    const cls = uid('cls');
    await db()
      .prepare(
        `INSERT INTO closures (id, drive_id, disposition, proposed_by, created_at) VALUES (?, ?, 'returned', ?, ?)`,
      )
      .bind(cls, d.id, d.members.chair, NOON)
      .run();
    expect(await approve(d.id, 'closure', cls, d.members.chair)).toMatch(/approver_is_author/);
  });

  it('refuses an approver who is not on this drive, and an approval for something on another drive', async () => {
    const h = harness();
    const a = await makeDrive(h);
    const b = await makeDrive(h);
    const csh = await rawCash(a.id, a.members.treasurer, a.members.secretary);
    expect(await approve(a.id, 'cash', csh, b.members.chair)).toMatch(/approver_not_on_committee/);
    expect(await approve(b.id, 'cash', csh, b.members.chair)).toMatch(/no_such_subject/);
  });

  it('has at most one decision per thing, and decisions cannot be changed or removed', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const csh = await rawCash(d.id, d.members.treasurer, d.members.secretary);
    expect(await approve(d.id, 'cash', csh, d.members.chair, 'reject')).toBe('');
    expect(await approve(d.id, 'cash', csh, d.members.signatory, 'approve')).toMatch(/UNIQUE/);
    expect(await refused(`UPDATE approvals SET decision = 'approve' WHERE subject_id = ?`, csh)).toMatch(/final/);
    expect(await refused(`DELETE FROM approvals WHERE subject_id = ?`, csh)).toMatch(/final/);
  });

  it('will not mark a cash entry approved without an approval row', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const csh = await rawCash(d.id, d.members.treasurer, d.members.secretary);
    expect(await refused(`UPDATE cash_entries SET status = 'approved' WHERE id = ?`, csh)).toMatch(/approval_required/);
  });

  it('will not let a decided entry change its decision or its amount', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const csh = await rawCash(d.id, d.members.treasurer, d.members.secretary);
    await approve(d.id, 'cash', csh, d.members.chair, 'reject');
    await db().prepare(`UPDATE cash_entries SET status = 'rejected' WHERE id = ?`).bind(csh).run();
    expect(await refused(`UPDATE cash_entries SET status = 'proposed' WHERE id = ?`, csh)).toMatch(/decided/);
    expect(await refused(`UPDATE cash_entries SET amount = 9 WHERE id = ?`, csh)).toMatch(/decided|changed/);
  });
});

describe('closed drives and frozen terms', () => {
  async function closedDrive() {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 1000);
    const prop = await (await d.as('chair')).post(`/api/d/${d.id}/closure`, { disposition: 'returned' });
    expect(prop.status).toBe(201);
    expect(
      (
        await (
          await d.as('signatory')
        ).post(`/api/d/${d.id}/closure/${prop.body.data.id}/decision`, { decision: 'approve' })
      ).status,
    ).toBe(200);
    return { h, d };
  }

  it('accepts no ledger entries, pledges, cash, spending, closings or new payments once closed', async () => {
    const { d } = await closedDrive();
    const posted = (await db()
      .prepare('SELECT id FROM cash_entries WHERE drive_id = ?')
      .bind(d.id)
      .first<{ id: string }>())!.id;
    expect(
      await refused(
        `INSERT INTO cash_entries (id, drive_id, amount, given_by, recorded_by, counted_by, client_key, created_at) VALUES (?, ?, 5, 'X', ?, ?, ?, ?)`,
        uid('csh'),
        d.id,
        d.members.treasurer,
        d.members.secretary,
        uid('k'),
        NOON,
      ),
    ).toMatch(/drive_closed/);
    expect(
      await refused(
        `INSERT INTO disbursements (id, drive_id, amount, payee, purpose, evidence_ref, proposed_by, client_key, created_at) VALUES (?, ?, 5, 'Payee', 'Purpose', 'Ref 1', ?, ?, ?)`,
        uid('dsb'),
        d.id,
        d.members.treasurer,
        uid('k'),
        NOON,
      ),
    ).toMatch(/drive_closed/);
    expect(
      await refused(
        `INSERT INTO pledges (id, drive_id, amount, promise_date, client_key, created_at) VALUES (?, ?, 5, '2026-12-01', ?, ?)`,
        uid('plg'),
        d.id,
        uid('k'),
        NOON,
      ),
    ).toMatch(/drive_closed/);
    expect(
      await refused(
        `INSERT INTO contributions (id, drive_id, reference, checkout_key, request_hash, idempotency_key, amount, list_amount, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'h', ?, 5, 5, 'requesting', ?, ?)`,
        uid('con'),
        d.id,
        uid('R').slice(0, 12),
        uid('k'),
        uid('i'),
        NOON,
        NOON,
      ),
    ).toMatch(/drive_closed/);
    expect(
      await refused(
        `INSERT INTO closures (id, drive_id, disposition, proposed_by, created_at) VALUES (?, ?, 'returned', ?, ?)`,
        uid('cls'),
        d.id,
        d.members.chair,
        NOON,
      ),
    ).toMatch(/drive_closed/);
    // A real, approved cash entry: the closed drive refuses it before anything else is looked at.
    expect(await ledgerInsert(d.id, 'cash_in', 'pot', 'in:cash', 1000, 'cash', posted)).toMatch(/drive_closed/);
  });

  it('a closed drive stays closed and its terms cannot change', async () => {
    const { d } = await closedDrive();
    expect(await refused(`UPDATE drives SET status = 'open' WHERE id = ?`, d.id)).toMatch(/stays closed/);
    expect(await refused(`UPDATE drives SET title = 'Other' WHERE id = ?`, d.id)).toMatch(/terms/);
    expect(await refused(`UPDATE drives SET target = 5 WHERE id = ?`, d.id)).toMatch(/terms/);
    expect(await refused(`DELETE FROM drives WHERE id = ?`, d.id)).toMatch(/cannot be deleted/);
  });

  it('the closing disposed of exactly the balance, so the closed pot is zero', async () => {
    const { d } = await closedDrive();
    const rows = await db()
      .prepare('SELECT kind, amount FROM ledger_entries WHERE drive_id = ? ORDER BY id')
      .bind(d.id)
      .all();
    expect(rows.results).toEqual([
      { kind: 'cash_in', amount: 1000 },
      { kind: 'disposition', amount: 1000 },
    ]);
  });

  it('a drive cannot be closed without an approved closing, and a disposition must equal the balance', async () => {
    const h = harness();
    const d = await makeDrive(h);
    await fund(d, 400);
    expect(await refused(`UPDATE drives SET status = 'closed', closed_at = ? WHERE id = ?`, NOON, d.id)).toMatch(
      /approval_required/,
    );
    const cls = uid('cls');
    await db()
      .prepare(
        `INSERT INTO closures (id, drive_id, disposition, proposed_by, created_at) VALUES (?, ?, 'returned', ?, ?)`,
      )
      .bind(cls, d.id, d.members.chair, NOON)
      .run();
    await approve(d.id, 'closure', cls, d.members.signatory);
    await db().prepare(`UPDATE closures SET status = 'approved', decided_at = ? WHERE id = ?`).bind(NOON, cls).run();
    expect(await ledgerInsert(d.id, 'disposition', 'out:balance', 'pot', 100, 'closure', cls)).toMatch(
      /disposition_must_equal_balance/,
    );
    expect(await ledgerInsert(d.id, 'disposition', 'out:balance', 'pot', 400, 'closure', cls)).toBe('');
  });

  it('the committee cannot be re-staffed after the drive exists', async () => {
    const h = harness();
    const d = await makeDrive(h);
    expect(
      await refused(`UPDATE committee_members SET user_id = ? WHERE id = ?`, d.users.chair.id, d.members.treasurer),
    ).toMatch(/committee/);
    expect(await refused(`DELETE FROM committee_members WHERE id = ?`, d.members.treasurer)).toMatch(/committee/);
  });
});

describe('payments and receipts', () => {
  it('a succeeded payment is final, and the same M-Pesa receipt posts once', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const id = await paid(h, d.id, { amount: 300 });
    expect(await refused(`UPDATE contributions SET status = 'failed' WHERE id = ?`, id)).toMatch(/final/);
    expect(await refused(`UPDATE contributions SET amount = 1 WHERE id = ?`, id)).toMatch(/identity/);
    const row = await db()
      .prepare('SELECT mpesa_receipt FROM contributions WHERE id = ?')
      .bind(id)
      .first<{ mpesa_receipt: string }>();
    expect(
      await refused(
        `INSERT INTO contributions (id, drive_id, reference, checkout_key, request_hash, idempotency_key, amount, list_amount, status, mpesa_receipt, counted, created_at, updated_at) VALUES (?, ?, ?, ?, 'h', ?, 300, 300, 'succeeded', ?, 1, ?, ?)`,
        uid('con'),
        d.id,
        uid('R').slice(0, 12),
        uid('k'),
        uid('i'),
        row!.mpesa_receipt,
        NOON,
        NOON,
      ),
    ).toMatch(/UNIQUE/);
  });

  it('payments, receipts and the audit log cannot be deleted or rewritten', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const id = await paid(h, d.id, { amount: 300 });
    expect(await refused('DELETE FROM contributions WHERE id = ?', id)).toMatch(/cannot be deleted/);
    expect(await refused('UPDATE receipts SET amount = 1 WHERE contribution_id = ?', id)).toMatch(/immutable/);
    expect(await refused('DELETE FROM receipts WHERE contribution_id = ?', id)).toMatch(/immutable/);
    expect(await refused('UPDATE audit_log SET action = ? WHERE id > 0', 'x')).toMatch(/append-only/);
    expect(await refused('DELETE FROM audit_log WHERE id > 0')).toMatch(/append-only/);
  });

  it('whole shillings only: the schema refuses fractions and out-of-range amounts', async () => {
    const h = harness();
    const d = await makeDrive(h);
    const csh = (amount: unknown) =>
      refused(
        `INSERT INTO cash_entries (id, drive_id, amount, given_by, recorded_by, counted_by, client_key, created_at) VALUES (?, ?, ?, 'X', ?, ?, ?, ?)`,
        uid('csh'),
        d.id,
        amount,
        d.members.treasurer,
        d.members.secretary,
        uid('k'),
        NOON,
      );
    expect(await csh(0)).toMatch(/constraint/i);
    expect(await csh(-1)).toMatch(/constraint/i);
    expect(await csh(20_000_000)).toMatch(/constraint/i);
  });
});
