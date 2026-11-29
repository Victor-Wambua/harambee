# Threat model

Scope: the Harambee Worker, its D1 database, the PWA, and the call to the payment gateway. Money moves through the
gateway and M-Pesa; Harambee keeps the books and decides what counts.

## Assets

| Asset                                     | Why it matters                                              |
| ----------------------------------------- | ----------------------------------------------------------- |
| The ledger and the pot balance            | The public record of money. Trust in a drive rests on it.   |
| Contributor phone numbers                 | Personal data. Never shown publicly.                        |
| Committee PINs and sessions               | Anyone signed in can record and approve.                    |
| Gateway secret key                        | Can create payment requests. Lives only as a Worker secret. |
| Signing, session, data and pepper secrets | Forge ids, sessions, decrypt phones.                        |
| Operator token                            | Resets the demo.                                            |

## Actors

Anonymous visitor; contributor; committee member acting in good faith; committee member acting badly; two members
colluding; someone with a stolen or shared phone; someone who can see the network; the gateway misbehaving; the operator.

## Abuse cases and what stops them

| #   | Abuse                                                               | Mitigation                                                                                                                                                                              | Proof                                                          |
| --- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 1   | A member approves their own cash or spending                        | Trigger `approver_is_author` plus service check; recorder, counter and proposer can never decide                                                                                        | `test/two-person.test.ts`, `test/schema.test.ts`               |
| 2   | Spending more than the pot holds                                    | Trigger `insufficient_balance`; service gives the friendly message                                                                                                                      | `test/two-person.test.ts`, `test/model.test.ts`                |
| 3   | Editing or deleting history                                         | Triggers block update and delete on the ledger and its sources                                                                                                                          | `test/schema.test.ts`                                          |
| 4   | Two members approve the same item at once                           | Unique approval per subject; second batch rolls back                                                                                                                                    | `test/two-person.test.ts`                                      |
| 5   | A forged "paid" entry                                               | Trigger `ledger_source_invalid`: `mpesa_in` needs a succeeded contribution with a receipt                                                                                               | `test/schema.test.ts`                                          |
| 6   | Counting a payment twice (duplicate callback, reload, double click) | Idempotency key stored before the call; state machine ignores repeats; receipt unique per contribution                                                                                  | `test/payments.test.ts`                                        |
| 7   | Payment after the drive closed                                      | Trigger `drive_closed`; late success goes to review, never auto-applied                                                                                                                 | `test/closing.test.ts`, `test/payments.test.ts`                |
| 8   | Gateway timeout or outage read as failure                           | "Unavailable" means outcome unknown; cron re-checks; user told to wait, not to retry blindly                                                                                            | `test/unreachable.test.ts`                                     |
| 9   | Guessing drive or receipt links                                     | 80 random bits plus HMAC tag; wrong tag rejected before any lookup                                                                                                                      | `unit/ids.test.ts`, `test/public.test.ts`                      |
| 10  | Guessing a committee PIN                                            | 5 failures lock the user with doubling back-off up to 1 h; 20 failures per address in 15 min                                                                                            | `test/auth.test.ts`, `test/ratelimit.test.ts`                  |
| 11  | CSRF                                                                | SameSite=Strict cookies, double-submit token, Origin check                                                                                                                              | `test/auth.test.ts`, `e2e/security.spec.ts`                    |
| 12  | Reading another drive's desk                                        | `requireSeat` returns 404 to non-members                                                                                                                                                | `test/desk.test.ts`                                            |
| 13  | Spreadsheet formula injection in the CSV                            | Text cells starting with `= + - @` or tab are prefixed; numbers pass through                                                                                                            | `unit/csv.test.ts`                                             |
| 14  | Phone numbers leaking                                               | Public views carry a short code only; encrypted phone cleared on settle or after 2 h; hash after 24 h                                                                                   | `test/retention.test.ts`, `test/public.test.ts`                |
| 15  | Spam drives, pledges, payments, reports                             | Per-user, per-address and per-drive limits; gateway's own per-phone limit mirrored                                                                                                      | `test/ratelimit.test.ts`                                       |
| 16  | Griefing: reporting a good drive to freeze it                       | Pausing needs 3 different reporters within 24 h and per-address report limits; a pause stops new pledges and payments only, the ledger stays public, and the committee sees the reports | `unit/drive-rules.test.ts`, `test/ratelimit.test.ts`           |
| 17  | Operator reset used by a stranger                                   | Routes exist only if `OPERATOR_TOKEN` is set; token compared in a header; failures rate-limited                                                                                         | `test/operator.test.ts`                                        |
| 18  | Script injection                                                    | CSP `script-src 'self'`, no inline script, no third-party host                                                                                                                          | `docs/evidence/headers.txt`, `docs/evidence/request-hosts.txt` |
| 19  | Over-cap payment                                                    | A secret key is capped at KES 150,000 per payment; the form says so and the server refuses                                                                                              | `test/payments.test.ts`                                        |

## Residual risks, stated plainly

- **The PIN is weak.** Six digits. Defence is lockout, the address limit, the pepper, and short sessions with an idle lock. An attacker who has the database and the pepper could brute-force offline; the cost is 20,000 PBKDF2 iterations per guess over a million values. A passkey or one-time code would be better (DECISIONS.md D7).
- **Two colluding members can spend the pot.** The rule stops one person, not two. Everything they do is public.
- **The organiser is unverified.** Harambee cannot tell a real school from a made-up one. The page says so on every drive.
- **A stolen unlocked phone** is a signed-in committee member for up to 180 s of idle time, 12 h in total.
- **The operator token is a bearer secret.** Leaking it allows a demo reset; it grants nothing else. Leave it unset in production.
- **Gateway trust.** If the gateway reports a false success, Harambee records it. The two-checks-disagree path sends it to review rather than apply it.

## ASVS 4.0.3 Level 1 items

| ASVS        | Requirement (short)                             | How it is met                                                                         | Evidence                                       |
| ----------- | ----------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 2.1.1       | Passwords at least 12 characters                | **Not met by design**: committee uses a 6-digit PIN with lockout. Stated above        | THREATS.md, D7                                 |
| 2.2.1       | Anti-automation on authentication               | Per-user lockout, per-address limit                                                   | `test/auth.test.ts`                            |
| 2.4.1       | Passwords stored with an approved KDF           | PBKDF2-SHA256, peppered, per-user salt                                                | `worker/auth.ts`, `docs/evidence/pin-hash.txt` |
| 3.2.1       | New session token on authentication             | A new random session on every login                                                   | `test/auth.test.ts`                            |
| 3.3.1       | Logout invalidates the session                  | Server deletes the session row                                                        | `test/auth.test.ts`                            |
| 3.3.2       | Session timeout                                 | 12 h absolute, 180 s idle lock                                                        | `test/auth.test.ts`                            |
| 3.4.1-3.4.3 | Cookie flags                                    | HttpOnly (session), SameSite=Strict, Secure over https                                | `docs/evidence/headers.txt`                    |
| 4.1.1-4.1.3 | Access control enforced server-side             | `requireSeat` on every committee route; role checks per action                        | `test/desk.test.ts`                            |
| 4.2.1       | No IDOR on records                              | Signed ids; membership check                                                          | `test/public.test.ts`, `test/desk.test.ts`     |
| 5.1.3       | Input validated                                 | Validation in `worker/domain/drive-rules.ts` and the services; integer money          | `unit/drive-rules.test.ts`                     |
| 5.3.3       | Output encoding                                 | Preact escapes text; no `innerHTML` anywhere in `web/src`                             | `grep -rn innerHTML web/src` returns nothing   |
| 5.3.4       | Parameterised queries                           | Every query uses bound parameters                                                     | `worker/services/*`                            |
| 7.1.1       | No credentials in logs                          | The only two log lines carry an error name and message, or the gateway failure reason | `worker/app.ts`, `worker/gateway/http.ts`      |
| 8.3.1       | Sensitive data not in URLs                      | Phones are posted in bodies, never in URLs                                            | `e2e/core.spec.ts`                             |
| 9.1.1       | TLS for all traffic                             | HSTS header; Workers serve https only                                                 | `docs/evidence/headers.txt`                    |
| 10.2.1      | No unauthorised code or backdoors               | Two production dependencies, audited                                                  | `npm run audit:deps`                           |
| 12.1.1      | Large file uploads limited                      | There are no uploads                                                                  | n/a                                            |
| 13.1.1      | Same API protections everywhere                 | One middleware stack for all `/api` routes                                            | `worker/app.ts`                                |
| 13.2.3      | CSRF protection on cookie-authed APIs           | Double-submit token plus Origin check                                                 | `e2e/security.spec.ts`                         |
| 14.2.1      | Components up to date, no known vulnerabilities | `npm audit`: 0 vulnerabilities; weekly Dependabot                                     | `docs/evidence` and CI                         |
| 14.4.x      | Security headers                                | CSP, nosniff, frame-ancestors none, no-referrer                                       | `docs/evidence/headers.txt`                    |
