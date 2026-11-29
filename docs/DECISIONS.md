# Decisions

Short records of the choices that shaped Harambee. Each: the decision, why, what it costs.

## D1. Pattern B: a Worker with D1 and an installable PWA

**Decision.** Cloudflare Worker (Hono) serving an API and a static Preact app, D1 for data, a service worker for offline shell.
**Why.** The money rules need a server and a transactional store. A PWA needs no store review and works on any phone.
**Cost.** D1 is SQLite with a small feature set; no stored procedures, row locks or long transactions.

## D2. Integer shillings, double-entry ledger, append-only

**Decision.** Every amount is an integer in KES. Each ledger entry has a debit and a credit account; the pot is one account.
**Why.** No rounding bugs; the balance is always derivable from the entries; a public ledger can be audited by summing it.
**Cost.** No cents. Fine for M-Pesa shilling amounts; would need a rethink for other currencies.

## D3. Enforce money rules in database triggers, and check in the service as well

**Decision.** Triggers block ledger updates and deletes, a negative pot, a closed drive, a decider who is the author, and an
`mpesa_in` entry without a succeeded contribution and receipt. The service checks first to give friendly errors.
**Why.** The invariants hold even if a route has a bug. Tests probe the triggers directly (`test/schema.test.ts`).
**Cost.** Error messages from triggers have to be mapped (`worker/lib/dberr.ts`). Triggers must be dropped inside the demo reset, which is why `demo_state` exists.

## D4. One D1 batch per decision

**Decision.** An approval is a single `db.batch`: guarded `INSERT ... SELECT` statements for the approval, the ledger entry and the status change.
**Why.** A D1 batch is a transaction, so a trigger failure rolls everything back, and two racing approvals cannot both succeed (unique approval per subject).
**Cost.** The SQL is denser than step-by-step code.

## D5. Pledges are separate from money

**Decision.** A pledge is its own row and never touches the ledger. Payments reference a pledge; `allocate()` splits a payment into fulfilled and gift.
**Why.** The core fraud is counting promises as money. The meter shows the two apart.
**Cost.** Two numbers to explain on every screen.

## D6. Payments: copy the proven gateway client

**Decision.** Reuse the client and the payment state machine from the Pay Link project: server-side secret key, `Idempotency-Key` stored before the call, `payment.status` as the truth, `needs_review` and `late_success` never applied automatically, same-key resend, a cron re-check.
**Why.** The hard cases (timeouts, duplicate callbacks, late success) were already solved and tested there.
**Cost.** Some code is duplicated rather than shared as a package.

## D7. 6-digit PIN for committee sign-in, not passwords

**Decision.** PBKDF2-SHA256 (20,000 iterations) over an HMAC pepper, per-user lockout with back-off, an address limit, 12 h sessions, an idle lock after 180 s.
**Why.** Committee members are ordinary people on shared phones; a PIN is what they already use for M-Pesa.
**Cost.** A 6-digit PIN has only a million values. The lockout and the pepper are the defence; THREATS.md says so plainly. 20,000 iterations is what the Workers CPU budget comfortably allows (about 2 ms in Node, `docs/evidence/pin-hash.txt`).

## D8. Signed capability ids instead of sequential ids

**Decision.** Drive, pledge and receipt ids are 80 random bits plus a 20-bit HMAC tag; the URL is the capability.
**Why.** A guess cannot be confirmed, and a typo is caught before a database lookup.
**Cost.** Links are long. Lost links cannot be recovered by anyone.

## D9. Contributors are shown by short code, never phone digits

**Decision.** A keyed short code (`C-XXXXX`) identifies a contributor on the public ledger. The encrypted phone on a contribution is cleared when it settles or after 2 hours.
**Why.** The ledger must be checkable without publishing personal data.
**Cost.** The treasurer cannot look up a contributor by number after retention has run.

## D10. Demo is a shared state with a nightly reset

**Decision.** `DEMO_MODE` seeds sample drives, shows a one-line banner with Details, and resets once per Nairobi day from the cron. An operator-token reset exists.
**Why.** A live demo must work for the next visitor. See quality bar section 14.
**Cost.** Visitors share data; the banner says so.

## D11. Reserve the banner height before the server answers

**Decision.** Before the first session response, the page keeps a 45 px slot for the demo bar and `main` has a viewport-high minimum.
**Why.** The first Lighthouse and layout-shift run showed a CLS of 0.69 on the home page and 0.82 on sign-in, because the bar and footer jumped. After the fix: 0 to 0.03.
**Cost.** A non-demo deployment briefly shows an empty strip.

## What I would change with more time

- Replace the PIN with a passkey or an SMS one-time code through a provider.
- Per-contribution refunds recorded as ledger entries with the same two-person rule.
- A `Worker` Durable Object per drive instead of D1 batches, to remove the batch-size limits.
- Share the gateway client with Pay Link as a package.
- Run Firefox and WebKit on every e2e spec, not just the core flow.
- Real-device testing (owner checklist in `ACCEPTANCE.md`).
