-- Harambee schema. All money is whole KES integers; all times are UTC epoch milliseconds; `deadline`, `promise_date`
-- are Africa/Nairobi calendar dates (YYYY-MM-DD).
--
-- The rules that must hold even if application code has a bug or two requests race are enforced here, by constraints
-- and triggers. test/schema.test.ts attacks every one of them directly:
--   * the ledger is append-only double entry (one debit account, one credit account, equal positive amount);
--   * the pot can never go negative (a spend or disposition larger than the pot's balance is refused);
--   * a closed drive accepts no new ledger entries, pledges, cash entries, spending or contributions;
--   * a cash entry, a spend and a closing are posted only after an approval by a DIFFERENT committee member
--     (not the one who recorded or counted the cash, not the one who proposed the spend or the closing);
--   * a payment is posted to the ledger only when its gateway status is `succeeded` and it has a receipt number;
--   * each thing has at most one decision (unique key), so the second of two racing approvals fails;
--   * audit log, approvals and ledger cannot be updated or deleted.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 40),
  -- PBKDF2-SHA256 over HMAC(PIN_PEPPER, pin). NULL = no PIN set yet (demo seed: set on first sign-in).
  pin_hash TEXT,
  pin_salt TEXT,
  pin_iterations INTEGER,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  csrf_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Sliding-window counters (sign-in failures, pledges, payments, verification, reports, drive creation).
CREATE TABLE rate_limits (
  bucket TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX rate_limits_bucket ON rate_limits(bucket, at);

CREATE TABLE drives (
  -- Signed id used in the public URL (80 random bits plus a 20-bit HMAC tag, see worker/domain/ids.ts).
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 60),
  purpose TEXT NOT NULL CHECK (length(purpose) BETWEEN 1 AND 600),
  occasion TEXT NOT NULL CHECK (occasion IN ('school_fees', 'wedding', 'funeral', 'medical', 'other')),
  target INTEGER NOT NULL CHECK (target BETWEEN 1 AND 10000000),
  deadline TEXT NOT NULL CHECK (deadline GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  -- Where contributors' money goes: the organiser's own till or number, shown as text. Harambee never holds money.
  payout_kind TEXT NOT NULL CHECK (payout_kind IN ('till', 'number')),
  payout_label TEXT NOT NULL CHECK (length(payout_label) BETWEEN 2 AND 40),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  -- On hold after reports: new pledges and payments pause. Lifted or applied by the operator.
  held INTEGER NOT NULL DEFAULT 0 CHECK (held IN (0, 1)),
  -- Shown on the demo's home page. Real deployments keep drives unlisted: only people with the link find them.
  listed INTEGER NOT NULL DEFAULT 0 CHECK (listed IN (0, 1)),
  created_by TEXT NOT NULL REFERENCES users(id),
  client_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  UNIQUE (created_by, client_key)
);

CREATE TRIGGER drives_terms_frozen BEFORE UPDATE ON drives
WHEN NEW.id IS NOT OLD.id OR NEW.title IS NOT OLD.title OR NEW.purpose IS NOT OLD.purpose
  OR NEW.occasion IS NOT OLD.occasion OR NEW.target IS NOT OLD.target OR NEW.deadline IS NOT OLD.deadline
  OR NEW.payout_kind IS NOT OLD.payout_kind OR NEW.payout_label IS NOT OLD.payout_label
  OR NEW.created_by IS NOT OLD.created_by
BEGIN
  SELECT RAISE(ABORT, 'a drive''s terms cannot be changed');
END;

CREATE TRIGGER drives_close_is_final BEFORE UPDATE ON drives
WHEN OLD.status = 'closed' AND (NEW.status IS NOT 'closed' OR NEW.closed_at IS NOT OLD.closed_at)
BEGIN
  SELECT RAISE(ABORT, 'a closed drive stays closed');
END;

-- A drive closes only through an approved closing.
CREATE TRIGGER drives_close_needs_approval BEFORE UPDATE ON drives
WHEN NEW.status = 'closed' AND OLD.status = 'open'
  AND NOT EXISTS (SELECT 1 FROM closures c WHERE c.drive_id = NEW.id AND c.status = 'approved')
BEGIN
  SELECT RAISE(ABORT, 'approval_required');
END;

CREATE TRIGGER drives_no_delete BEFORE DELETE ON drives
BEGIN
  SELECT RAISE(ABORT, 'drives cannot be deleted');
END;

CREATE TABLE committee_members (
  id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES drives(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('chair', 'treasurer', 'secretary', 'signatory')),
  created_at INTEGER NOT NULL,
  UNIQUE (drive_id, role),
  UNIQUE (drive_id, user_id)
);
CREATE INDEX committee_user ON committee_members(user_id);

-- The committee is fixed once the drive exists: a rule that can be re-staffed by one person is not a two-person rule.
CREATE TRIGGER committee_no_update BEFORE UPDATE ON committee_members
BEGIN
  SELECT RAISE(ABORT, 'the committee cannot be changed');
END;

CREATE TRIGGER committee_no_delete BEFORE DELETE ON committee_members
BEGIN
  SELECT RAISE(ABORT, 'the committee cannot be changed');
END;

-- A pledge is a promise, not money. Fulfilment is never stored: it is derived from payments (worker/domain/pledges.ts).
CREATE TABLE pledges (
  -- Signed id: the pledger's capability to see, pay or withdraw their own pledge.
  id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES drives(id),
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 1000000),
  name TEXT CHECK (name IS NULL OR length(name) BETWEEN 1 AND 40),
  show_name INTEGER NOT NULL DEFAULT 0 CHECK (show_name IN (0, 1) AND (show_name = 0 OR name IS NOT NULL)),
  promise_date TEXT NOT NULL CHECK (promise_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  -- Never shown. The keyed hash is for limits and the masked copy tells the treasurer which pledge is whose. The full
  -- number is not kept: reminders are drafts the treasurer sends from their own phone, and a prompt asks for the number again.
  phone_hash TEXT,
  phone_masked TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  client_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  withdrawn_at INTEGER,
  UNIQUE (drive_id, client_key)
);
CREATE INDEX pledges_drive ON pledges(drive_id, created_at);

CREATE TRIGGER pledges_terms_frozen BEFORE UPDATE ON pledges
WHEN NEW.drive_id IS NOT OLD.drive_id OR NEW.amount IS NOT OLD.amount OR NEW.promise_date IS NOT OLD.promise_date
  OR NEW.created_at IS NOT OLD.created_at OR (OLD.status = 'withdrawn' AND NEW.status IS NOT 'withdrawn')
BEGIN
  SELECT RAISE(ABORT, 'a pledge''s terms cannot be changed');
END;

CREATE TRIGGER pledges_open_drive_only BEFORE INSERT ON pledges
WHEN (SELECT status FROM drives WHERE id = NEW.drive_id) IS NOT 'open'
BEGIN
  SELECT RAISE(ABORT, 'drive_closed');
END;

CREATE TRIGGER pledges_no_delete BEFORE DELETE ON pledges
BEGIN
  SELECT RAISE(ABORT, 'pledges cannot be deleted');
END;

-- One row per contributor payment attempt: one gateway payment per row.
CREATE TABLE contributions (
  -- Unguessable (96 random bits): the contributor's capability to follow this payment.
  id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES drives(id),
  -- The pledge this payment is meant to fulfil, or NULL for a gift.
  pledge_id TEXT REFERENCES pledges(id),
  -- Sent to the gateway as `reference` (12 characters: Safaricom shows 12).
  reference TEXT NOT NULL UNIQUE,
  checkout_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  -- The gateway Idempotency-Key, persisted before the gateway is called.
  idempotency_key TEXT NOT NULL UNIQUE,
  -- What the gateway is asked to charge. In the sandbox environment this is a flat KES 1.
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 150000),
  -- What the contributor asked to give (differs from `amount` only in the sandbox environment).
  list_amount INTEGER NOT NULL CHECK (list_amount BETWEEN 1 AND 150000),
  name TEXT CHECK (name IS NULL OR length(name) BETWEEN 1 AND 40),
  show_name INTEGER NOT NULL DEFAULT 0 CHECK (show_name IN (0, 1) AND (show_name = 0 OR name IS NOT NULL)),
  -- A short keyed code (not reversible without DATA_SECRET) that lets the public ledger show "the same contributor"
  -- without any phone digits.
  contributor_code TEXT,
  phone_hash TEXT,
  phone_masked TEXT,
  -- Only while the payment is open, so a lost create can be re-sent. Cleared as soon as it settles.
  phone_enc TEXT,
  scenario TEXT,
  status TEXT NOT NULL CHECK (status IN
    ('requesting', 'pending', 'succeeded', 'failed', 'cancelled', 'timed_out', 'needs_review')),
  confirming INTEGER NOT NULL DEFAULT 0 CHECK (confirming IN (0, 1)),
  reason TEXT,
  result_desc TEXT,
  flags TEXT NOT NULL DEFAULT '[]',
  gateway_payment_id TEXT,
  -- Only ever set from a verified (succeeded) gateway payment.
  mpesa_receipt TEXT,
  -- 1 when this success was posted to the ledger. 0 for a success after the drive closed.
  counted INTEGER NOT NULL DEFAULT 0 CHECK (counted IN (0, 1) AND (counted = 0 OR status = 'succeeded')),
  -- A person's decision on a payment that needed one (needs_review, or received after the drive closed).
  resolution TEXT CHECK (resolution IN ('recorded', 'not_received', 'acknowledged')),
  resolution_note TEXT,
  resolved_by TEXT REFERENCES committee_members(id),
  resolved_at INTEGER,
  expires_at INTEGER,
  last_checked_at INTEGER NOT NULL DEFAULT 0,
  send_failures INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  apply_token TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  settled_at INTEGER,
  UNIQUE (drive_id, checkout_key)
);
CREATE INDEX contributions_drive ON contributions(drive_id, created_at);
CREATE INDEX contributions_status ON contributions(status, last_checked_at);
CREATE INDEX contributions_pledge ON contributions(pledge_id);
-- The same gateway payment, or the same M-Pesa receipt, can be posted to a ledger only once.
CREATE UNIQUE INDEX contributions_one_per_gateway_payment ON contributions(gateway_payment_id)
  WHERE gateway_payment_id IS NOT NULL;
CREATE UNIQUE INDEX contributions_one_counted_per_receipt ON contributions(mpesa_receipt)
  WHERE counted = 1 AND mpesa_receipt IS NOT NULL;

CREATE TRIGGER contributions_open_drive_only BEFORE INSERT ON contributions
WHEN (SELECT status FROM drives WHERE id = NEW.drive_id) IS NOT 'open'
BEGIN
  SELECT RAISE(ABORT, 'drive_closed');
END;

CREATE TRIGGER contributions_identity_frozen BEFORE UPDATE ON contributions
WHEN NEW.drive_id IS NOT OLD.drive_id OR NEW.pledge_id IS NOT OLD.pledge_id OR NEW.amount IS NOT OLD.amount
  OR NEW.list_amount IS NOT OLD.list_amount OR NEW.reference IS NOT OLD.reference
  OR NEW.checkout_key IS NOT OLD.checkout_key OR NEW.idempotency_key IS NOT OLD.idempotency_key
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'a payment''s identity and amount cannot be changed');
END;

CREATE TRIGGER contributions_success_is_final BEFORE UPDATE ON contributions
WHEN OLD.status = 'succeeded'
  AND (NEW.status IS NOT 'succeeded' OR NEW.counted < OLD.counted OR NEW.mpesa_receipt IS NOT OLD.mpesa_receipt)
BEGIN
  SELECT RAISE(ABORT, 'a succeeded payment is final');
END;

CREATE TRIGGER contributions_no_delete BEFORE DELETE ON contributions
BEGIN
  SELECT RAISE(ABORT, 'payments cannot be deleted');
END;

-- Cash received, recorded by the treasurer and counted by a named member. It counts only once a different member approves.
CREATE TABLE cash_entries (
  id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES drives(id),
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 10000000),
  -- Who gave it. Public only when show_name = 1.
  given_by TEXT NOT NULL CHECK (length(given_by) BETWEEN 1 AND 40),
  show_name INTEGER NOT NULL DEFAULT 0 CHECK (show_name IN (0, 1)),
  pledge_id TEXT REFERENCES pledges(id),
  -- A payment that needed review and was recorded by a person comes in here, never straight into the ledger.
  source_contribution_id TEXT UNIQUE REFERENCES contributions(id),
  recorded_by TEXT NOT NULL REFERENCES committee_members(id),
  counted_by TEXT NOT NULL REFERENCES committee_members(id),
  note TEXT CHECK (note IS NULL OR length(note) <= 120),
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  client_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  UNIQUE (drive_id, client_key)
);
CREATE INDEX cash_drive ON cash_entries(drive_id, created_at);

CREATE TRIGGER cash_open_drive_only BEFORE INSERT ON cash_entries
WHEN (SELECT status FROM drives WHERE id = NEW.drive_id) IS NOT 'open'
BEGIN
  SELECT RAISE(ABORT, 'drive_closed');
END;

CREATE TRIGGER cash_members_on_drive BEFORE INSERT ON cash_entries
WHEN NOT EXISTS (SELECT 1 FROM committee_members m WHERE m.id = NEW.recorded_by AND m.drive_id = NEW.drive_id)
  OR NOT EXISTS (SELECT 1 FROM committee_members m WHERE m.id = NEW.counted_by AND m.drive_id = NEW.drive_id)
BEGIN
  SELECT RAISE(ABORT, 'member_not_on_committee');
END;

CREATE TRIGGER cash_frozen BEFORE UPDATE ON cash_entries
WHEN NEW.drive_id IS NOT OLD.drive_id OR NEW.amount IS NOT OLD.amount OR NEW.given_by IS NOT OLD.given_by
  OR NEW.pledge_id IS NOT OLD.pledge_id OR NEW.recorded_by IS NOT OLD.recorded_by OR NEW.counted_by IS NOT OLD.counted_by
  OR NEW.source_contribution_id IS NOT OLD.source_contribution_id OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.status <> 'proposed' AND NEW.status IS NOT OLD.status)
BEGIN
  SELECT RAISE(ABORT, 'a cash entry cannot be changed once decided');
END;

CREATE TRIGGER cash_approved_needs_approval BEFORE UPDATE ON cash_entries
WHEN NEW.status = 'approved' AND OLD.status = 'proposed'
  AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.subject_type = 'cash' AND a.subject_id = NEW.id AND a.decision = 'approve')
BEGIN
  SELECT RAISE(ABORT, 'approval_required');
END;

CREATE TRIGGER cash_no_delete BEFORE DELETE ON cash_entries
BEGIN
  SELECT RAISE(ABORT, 'cash entries cannot be deleted');
END;

-- Spending the committee wants to record. The treasurer proposes; a different member approves.
CREATE TABLE disbursements (
  id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES drives(id),
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 10000000),
  payee TEXT NOT NULL CHECK (length(payee) BETWEEN 2 AND 60),
  purpose TEXT NOT NULL CHECK (length(purpose) BETWEEN 3 AND 120),
  -- Where the evidence is kept (a receipt number, an invoice number). Not the evidence itself.
  evidence_ref TEXT NOT NULL CHECK (length(evidence_ref) BETWEEN 2 AND 60),
  proposed_by TEXT NOT NULL REFERENCES committee_members(id),
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  client_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  UNIQUE (drive_id, client_key)
);
CREATE INDEX disbursements_drive ON disbursements(drive_id, created_at);

CREATE TRIGGER disbursements_open_drive_only BEFORE INSERT ON disbursements
WHEN (SELECT status FROM drives WHERE id = NEW.drive_id) IS NOT 'open'
BEGIN
  SELECT RAISE(ABORT, 'drive_closed');
END;

CREATE TRIGGER disbursements_member_on_drive BEFORE INSERT ON disbursements
WHEN NOT EXISTS (SELECT 1 FROM committee_members m WHERE m.id = NEW.proposed_by AND m.drive_id = NEW.drive_id)
BEGIN
  SELECT RAISE(ABORT, 'member_not_on_committee');
END;

CREATE TRIGGER disbursements_frozen BEFORE UPDATE ON disbursements
WHEN NEW.drive_id IS NOT OLD.drive_id OR NEW.amount IS NOT OLD.amount OR NEW.payee IS NOT OLD.payee
  OR NEW.purpose IS NOT OLD.purpose OR NEW.evidence_ref IS NOT OLD.evidence_ref OR NEW.proposed_by IS NOT OLD.proposed_by
  OR NEW.created_at IS NOT OLD.created_at OR (OLD.status <> 'proposed' AND NEW.status IS NOT OLD.status)
BEGIN
  SELECT RAISE(ABORT, 'spending cannot be changed once decided');
END;

CREATE TRIGGER disbursements_approved_needs_approval BEFORE UPDATE ON disbursements
WHEN NEW.status = 'approved' AND OLD.status = 'proposed'
  AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.subject_type = 'disbursement' AND a.subject_id = NEW.id AND a.decision = 'approve')
BEGIN
  SELECT RAISE(ABORT, 'approval_required');
END;

CREATE TRIGGER disbursements_no_delete BEFORE DELETE ON disbursements
BEGIN
  SELECT RAISE(ABORT, 'spending cannot be deleted');
END;

-- Closing the drive. The chair proposes with a decision about any balance; a different member approves.
CREATE TABLE closures (
  id TEXT PRIMARY KEY,
  drive_id TEXT NOT NULL REFERENCES drives(id),
  disposition TEXT NOT NULL CHECK (disposition IN ('returned', 'carried')),
  -- When carried to another purpose: what and why. Required then, empty otherwise.
  carried_to TEXT CHECK (carried_to IS NULL OR length(carried_to) BETWEEN 3 AND 120),
  proposed_by TEXT NOT NULL REFERENCES committee_members(id),
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  CHECK ((disposition = 'carried') = (carried_to IS NOT NULL))
);
-- At most one live closing per drive.
CREATE UNIQUE INDEX closures_one_live ON closures(drive_id) WHERE status IN ('proposed', 'approved');

CREATE TRIGGER closures_open_drive_only BEFORE INSERT ON closures
WHEN (SELECT status FROM drives WHERE id = NEW.drive_id) IS NOT 'open'
BEGIN
  SELECT RAISE(ABORT, 'drive_closed');
END;

CREATE TRIGGER closures_frozen BEFORE UPDATE ON closures
WHEN NEW.drive_id IS NOT OLD.drive_id OR NEW.disposition IS NOT OLD.disposition OR NEW.carried_to IS NOT OLD.carried_to
  OR NEW.proposed_by IS NOT OLD.proposed_by OR (OLD.status <> 'proposed' AND NEW.status IS NOT OLD.status)
BEGIN
  SELECT RAISE(ABORT, 'a closing cannot be changed once decided');
END;

CREATE TRIGGER closures_approved_needs_approval BEFORE UPDATE ON closures
WHEN NEW.status = 'approved' AND OLD.status = 'proposed'
  AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.subject_type = 'closure' AND a.subject_id = NEW.id AND a.decision = 'approve')
BEGIN
  SELECT RAISE(ABORT, 'approval_required');
END;

CREATE TRIGGER closures_no_delete BEFORE DELETE ON closures
BEGIN
  SELECT RAISE(ABORT, 'a closing cannot be deleted');
END;

-- One decision per thing. The unique key is what makes the second of two racing approvals fail.
CREATE TABLE approvals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  drive_id TEXT NOT NULL REFERENCES drives(id),
  subject_type TEXT NOT NULL CHECK (subject_type IN ('cash', 'disbursement', 'closure')),
  subject_id TEXT NOT NULL,
  approver_member_id TEXT NOT NULL REFERENCES committee_members(id),
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'reject')),
  note TEXT CHECK (note IS NULL OR length(note) <= 120),
  at INTEGER NOT NULL,
  UNIQUE (subject_type, subject_id)
);

CREATE TRIGGER approvals_subject_on_drive BEFORE INSERT ON approvals
WHEN NOT (
  (NEW.subject_type = 'cash' AND EXISTS (SELECT 1 FROM cash_entries c WHERE c.id = NEW.subject_id AND c.drive_id = NEW.drive_id))
  OR (NEW.subject_type = 'disbursement' AND EXISTS (SELECT 1 FROM disbursements d WHERE d.id = NEW.subject_id AND d.drive_id = NEW.drive_id))
  OR (NEW.subject_type = 'closure' AND EXISTS (SELECT 1 FROM closures x WHERE x.id = NEW.subject_id AND x.drive_id = NEW.drive_id))
)
BEGIN
  SELECT RAISE(ABORT, 'no_such_subject');
END;

CREATE TRIGGER approvals_approver_on_committee BEFORE INSERT ON approvals
WHEN NOT EXISTS (SELECT 1 FROM committee_members m WHERE m.id = NEW.approver_member_id AND m.drive_id = NEW.drive_id)
BEGIN
  SELECT RAISE(ABORT, 'approver_not_on_committee');
END;

-- The two-person rule. Whoever recorded or counted the cash, proposed the spend, or proposed the closing cannot decide it.
CREATE TRIGGER approvals_not_the_author BEFORE INSERT ON approvals
WHEN (NEW.subject_type = 'cash' AND EXISTS (
        SELECT 1 FROM cash_entries c
        WHERE c.id = NEW.subject_id AND (c.recorded_by = NEW.approver_member_id OR c.counted_by = NEW.approver_member_id)))
  OR (NEW.subject_type = 'disbursement' AND EXISTS (
        SELECT 1 FROM disbursements d WHERE d.id = NEW.subject_id AND d.proposed_by = NEW.approver_member_id))
  OR (NEW.subject_type = 'closure' AND EXISTS (
        SELECT 1 FROM closures x WHERE x.id = NEW.subject_id AND x.proposed_by = NEW.approver_member_id))
BEGIN
  SELECT RAISE(ABORT, 'approver_is_author');
END;

CREATE TRIGGER approvals_no_update BEFORE UPDATE ON approvals
BEGIN
  SELECT RAISE(ABORT, 'approvals are final');
END;

CREATE TRIGGER approvals_no_delete BEFORE DELETE ON approvals
BEGIN
  SELECT RAISE(ABORT, 'approvals are final');
END;

-- The ledger: an append-only double-entry journal. The drive's money is the `pot` account. Money in debits the pot and
-- credits where it came from; money out credits the pot and debits where it went. Every entry therefore balances, and the
-- pot's balance is the sum of its debits minus the sum of its credits.
CREATE TABLE ledger_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  drive_id TEXT NOT NULL REFERENCES drives(id),
  kind TEXT NOT NULL CHECK (kind IN ('mpesa_in', 'cash_in', 'spend', 'disposition')),
  debit_account TEXT NOT NULL,
  credit_account TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  source_type TEXT NOT NULL CHECK (source_type IN ('contribution', 'cash', 'disbursement', 'closure')),
  source_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  CHECK (debit_account <> credit_account),
  CHECK (
    (kind = 'mpesa_in' AND debit_account = 'pot' AND credit_account = 'in:mpesa' AND source_type = 'contribution')
    OR (kind = 'cash_in' AND debit_account = 'pot' AND credit_account = 'in:cash' AND source_type = 'cash')
    OR (kind = 'spend' AND debit_account = 'out:payee' AND credit_account = 'pot' AND source_type = 'disbursement')
    OR (kind = 'disposition' AND debit_account = 'out:balance' AND credit_account = 'pot' AND source_type = 'closure')
  ),
  -- A thing is posted once, whatever the application code does (a payment callback delivered twice, a retried approval).
  UNIQUE (source_type, source_id)
);
CREATE INDEX ledger_drive ON ledger_entries(drive_id, id);

CREATE TRIGGER ledger_open_drive_only BEFORE INSERT ON ledger_entries
WHEN (SELECT status FROM drives WHERE id = NEW.drive_id) IS NOT 'open'
BEGIN
  SELECT RAISE(ABORT, 'drive_closed');
END;

-- The pot never goes negative: nothing leaves it that it does not hold.
CREATE TRIGGER ledger_pot_not_negative BEFORE INSERT ON ledger_entries
WHEN NEW.credit_account = 'pot' AND NEW.amount > (
  SELECT COALESCE(SUM(CASE WHEN debit_account = 'pot' THEN amount ELSE -amount END), 0)
  FROM ledger_entries WHERE drive_id = NEW.drive_id AND (debit_account = 'pot' OR credit_account = 'pot'))
BEGIN
  SELECT RAISE(ABORT, 'insufficient_balance');
END;

-- Closing disposes of exactly what is left, so a closed drive's pot ends at zero.
CREATE TRIGGER ledger_disposition_is_the_balance BEFORE INSERT ON ledger_entries
WHEN NEW.kind = 'disposition' AND NEW.amount IS NOT (
  SELECT COALESCE(SUM(CASE WHEN debit_account = 'pot' THEN amount ELSE -amount END), 0)
  FROM ledger_entries WHERE drive_id = NEW.drive_id AND (debit_account = 'pot' OR credit_account = 'pot'))
BEGIN
  SELECT RAISE(ABORT, 'disposition_must_equal_balance');
END;

-- An entry is posted only for something that exists, in the same drive, for the same amount, in the right state:
-- a payment the gateway said succeeded (with an M-Pesa receipt), or cash, spending or a closing that a different
-- member approved.
CREATE TRIGGER ledger_source_is_valid BEFORE INSERT ON ledger_entries
WHEN NOT (
  (NEW.source_type = 'contribution' AND EXISTS (
     SELECT 1 FROM contributions c
     WHERE c.id = NEW.source_id AND c.drive_id = NEW.drive_id AND c.status = 'succeeded' AND c.amount = NEW.amount
       AND c.mpesa_receipt IS NOT NULL AND c.mpesa_receipt <> ''))
  OR (NEW.source_type = 'cash' AND EXISTS (
     SELECT 1 FROM cash_entries c
     JOIN approvals a ON a.subject_type = 'cash' AND a.subject_id = c.id AND a.decision = 'approve'
     WHERE c.id = NEW.source_id AND c.drive_id = NEW.drive_id AND c.amount = NEW.amount AND c.status = 'approved'))
  OR (NEW.source_type = 'disbursement' AND EXISTS (
     SELECT 1 FROM disbursements d
     JOIN approvals a ON a.subject_type = 'disbursement' AND a.subject_id = d.id AND a.decision = 'approve'
     WHERE d.id = NEW.source_id AND d.drive_id = NEW.drive_id AND d.amount = NEW.amount AND d.status = 'approved'))
  OR (NEW.source_type = 'closure' AND EXISTS (
     SELECT 1 FROM closures x
     JOIN approvals a ON a.subject_type = 'closure' AND a.subject_id = x.id AND a.decision = 'approve'
     WHERE x.id = NEW.source_id AND x.drive_id = NEW.drive_id AND x.status = 'approved'))
)
BEGIN
  SELECT RAISE(ABORT, 'ledger_source_invalid');
END;

CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'the ledger is append-only');
END;

CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'the ledger is append-only');
END;

-- A receipt is the contributor's proof of payment. It exists only for a counted, succeeded payment, and never changes.
CREATE TABLE receipts (
  -- Signed id used in the public URL.
  id TEXT PRIMARY KEY,
  contribution_id TEXT NOT NULL UNIQUE REFERENCES contributions(id),
  drive_id TEXT NOT NULL REFERENCES drives(id),
  -- The verify code (50 bits of an HMAC), unique and looked up by anyone who holds it.
  code TEXT NOT NULL UNIQUE,
  drive_title TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 150000),
  mpesa_receipt TEXT NOT NULL,
  paid_at INTEGER NOT NULL,
  -- Full HMAC over the fields above, recomputed on every verification.
  proof TEXT NOT NULL
);
CREATE INDEX receipts_drive ON receipts(drive_id);

CREATE TRIGGER receipts_need_counted_success BEFORE INSERT ON receipts
WHEN NOT EXISTS (
  SELECT 1 FROM contributions c
  WHERE c.id = NEW.contribution_id AND c.status = 'succeeded' AND c.counted = 1 AND c.amount = NEW.amount
    AND c.drive_id = NEW.drive_id
)
BEGIN
  SELECT RAISE(ABORT, 'a receipt needs a counted succeeded payment');
END;

CREATE TRIGGER receipts_no_update BEFORE UPDATE ON receipts
BEGIN
  SELECT RAISE(ABORT, 'receipts are immutable');
END;

CREATE TRIGGER receipts_no_delete BEFORE DELETE ON receipts
BEGIN
  SELECT RAISE(ABORT, 'receipts are immutable');
END;

-- Reports of a drive. One per address per drive; three distinct addresses put the drive on hold.
CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  drive_id TEXT NOT NULL REFERENCES drives(id),
  reason TEXT NOT NULL CHECK (reason IN ('fake', 'not_the_organiser', 'wrong_details', 'other')),
  note TEXT CHECK (note IS NULL OR length(note) <= 200),
  reporter_hash TEXT NOT NULL,
  -- Set when the operator lifts a hold: reviewed reports no longer count towards one.
  reviewed INTEGER NOT NULL DEFAULT 0 CHECK (reviewed IN (0, 1)),
  created_at INTEGER NOT NULL,
  UNIQUE (drive_id, reporter_hash)
);

-- Append-only audit log. Never holds numbers, PINs, keys or names of contributors.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  drive_id TEXT,
  at INTEGER NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  subject TEXT,
  detail TEXT NOT NULL DEFAULT '{}',
  ip_hash TEXT
);
CREATE INDEX audit_at ON audit_log(drive_id, at);

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
