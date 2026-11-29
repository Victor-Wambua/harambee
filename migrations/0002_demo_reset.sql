-- Demo reset. A demo deployment (DEMO_MODE=true) puts its data back to the seed nightly at Nairobi midnight and when the
-- operator asks. Drives, payments, the ledger and the rest are otherwise undeletable by trigger, so the reset needs one
-- narrow exception: a flag that is 1 only inside the single database batch that performs the reset. The batch is one
-- transaction, so nothing else ever sees the flag as 1 and it rolls back with the batch if the batch fails.
-- The audit log stays append-only and is never touched by a reset; the reset adds its own entry to it.
-- Only DELETE gets the exception: the committee, approvals and ledger rules in 0001 are otherwise unchanged.

CREATE TABLE demo_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  resetting INTEGER NOT NULL DEFAULT 0 CHECK (resetting IN (0, 1)),
  -- The Nairobi calendar day of the last reset, so the nightly reset runs once per day.
  last_reset_day TEXT
);
INSERT INTO demo_state (id) VALUES (1);

DROP TRIGGER drives_no_delete;
CREATE TRIGGER drives_no_delete BEFORE DELETE ON drives
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'drives cannot be deleted');
END;

DROP TRIGGER committee_no_delete;
CREATE TRIGGER committee_no_delete BEFORE DELETE ON committee_members
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'the committee cannot be changed');
END;

DROP TRIGGER pledges_no_delete;
CREATE TRIGGER pledges_no_delete BEFORE DELETE ON pledges
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'pledges cannot be deleted');
END;

DROP TRIGGER contributions_no_delete;
CREATE TRIGGER contributions_no_delete BEFORE DELETE ON contributions
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'payments cannot be deleted');
END;

DROP TRIGGER cash_no_delete;
CREATE TRIGGER cash_no_delete BEFORE DELETE ON cash_entries
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'cash entries cannot be deleted');
END;

DROP TRIGGER disbursements_no_delete;
CREATE TRIGGER disbursements_no_delete BEFORE DELETE ON disbursements
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'spending cannot be deleted');
END;

DROP TRIGGER closures_no_delete;
CREATE TRIGGER closures_no_delete BEFORE DELETE ON closures
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'a closing cannot be deleted');
END;

DROP TRIGGER approvals_no_delete;
CREATE TRIGGER approvals_no_delete BEFORE DELETE ON approvals
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'approvals are final');
END;

DROP TRIGGER ledger_no_delete;
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger_entries
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'the ledger is append-only');
END;

DROP TRIGGER receipts_no_delete;
CREATE TRIGGER receipts_no_delete BEFORE DELETE ON receipts
WHEN (SELECT resetting FROM demo_state WHERE id = 1) = 0
BEGIN
  SELECT RAISE(ABORT, 'receipts are immutable');
END;
