# Case study: Harambee

## The brief

Build the fundraising-drive tool a Kenyan committee would actually trust: pledges that are not counted as money,
M-Pesa contributions, a spending rule that needs two people, and a ledger anyone can read. Make it a real piece of
engineering (tests, threat model, honest limits), small enough to load fast on a cheap phone.

## What I built

A Cloudflare Worker (Hono) and D1 database behind a 32 KB (gzip) Preact PWA. A shared money domain in plain TypeScript
(`worker/domain/`), tested without a database. Money rules written twice: in the services for friendly errors and in D1
triggers so they cannot be bypassed. A gateway client reused from an earlier project, with the same care about
timeouts, duplicates and late results.

## The decisions that mattered

1. **Pledges are not money.** They live in their own table and never touch the ledger. The meter shows received and promised apart.
2. **The database is the last line of defence.** Append-only ledger, no negative pot, no self-approval, no entry from a payment that did not succeed: all triggers.
3. **A decision is one batch.** Approval, ledger entry and status change commit together or not at all; two racing approvals cannot both win.
4. **Privacy by retention.** Phones are encrypted, cleared on settlement, and never on a public page.

## What went wrong, and what I did

**The CSV export turned `-200` into text.** The formula-injection guard prefixed every cell starting with `-`, which
included a spend shown as a negative number, so spreadsheets read it as text. I found it while checking the export against the ledger. The fix passes numbers through unchanged and prefixes only text; the regression test is in
`unit/csv.test.ts`.

**Layout shift of 0.69 on the home page.** The first real measurement (4x CPU, Slow 4G) showed the demo bar and footer
jumping when the server answered. Lighthouse would have scored it, but I wanted the number first. Reserving the bar's
height and giving `main` a viewport-high minimum took CLS to 0 on three pages and 0.03 on home. A side effect I then
caught in the offline test: the reserved slot hid the offline notice when the first request failed, fixed by reserving
only while online.

**A figure broke across two lines at 320 px.** Rule: no money figure may wrap. A test counts real lines by vertical
overlap (my first version flagged a small "KES" beside a large number as a break). It found a receipt page scrolling
sideways at 320 and 360 px; `<dl>` now stacks under 30 rem.

**A mutation check, and what it showed.** To see whether the tests would notice, I removed the unique-approval
constraint from the schema and ran the money suites. Exactly one test failed: the schema test for "at most one decision
per thing". The race test in `test/two-person.test.ts` stayed green, because the service's guarded
`INSERT ... SELECT` refuses a second decision before the constraint is reached. That is defence in depth, and it
also means the race test does not prove the constraint on its own; the schema test does. Both are kept, and the
mutation is reverted. An earlier mutation edit also reverted an uncommitted schema change, which is why I now
commit before experimenting.

**I lost the working directory twice.** The scratch area was cleared with nothing pushed. I rebuilt from the plan and
from memory of the code, then changed the habit: every command checks the clone exists, and every file write is
committed and pushed in the same command. Two documents (product and decisions) were lost in the second wipe and had
to be rewritten from scratch; they are in this commit.

**A Dependabot update that cannot work.** The npm group tried TypeScript 7, which the pinned typescript-eslint does not
accept; `npm ci` failed in 14 seconds. I closed it with the reason and added an ignore for major TypeScript bumps until the linter catches up. The actions group passed and was merged.

## What I would do differently

Write the layout-shift measurement first, not last. Put the screenshots script in place before the UI, so every view is
looked at as it is built rather than at the end. Commit after every file from the first hour.

## Numbers

|                                           |                                             |
| ----------------------------------------- | ------------------------------------------- |
| Unit tests (property tests included)      | 143                                         |
| Integration tests, in the Workers runtime | 162                                         |
| End-to-end specs (Chromium phone project) | 17                                          |
| Domain coverage                           | 100 % statements, 99.25 % branches          |
| Shell JS, gzip                            | 32 KB (budget 150 KB)                       |
| Lighthouse mobile (lab)                   | 100 / 100 / 100 / 100 on six pages          |
| axe serious or critical                   | 0, every view, 320 and 1440 px, both themes |
| Production dependencies                   | 2 (hono, preact), 0 known vulnerabilities   |
