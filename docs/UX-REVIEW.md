# UX review

A review of the screens against Nielsen's ten heuristics, with the steps counted and the states listed. Screenshots
are in `docs/screenshots/` (names below are prefixes; add `-<width>-<light|dark>.png`).

## Core flows and their steps

| Flow                    | Steps from the shared link                                                                       | Notes                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Pledge                  | 1 open page, 2 Pledge, 3 amount, date and phone, 4 submit: **4**                                 | No account. The pledge page offers "Pay now" right away.                                      |
| Pay                     | 1 open page, 2 Pay now, 3 amount and phone, 4 send, 5 approve on the phone: **5** (4 in the app) | The screen says "Check your phone", then "Confirming", then "Paid". It never says Paid early. |
| Check a receipt         | 1 receipt link or Check a receipt, 2 enter the code: **2**                                       | Case-insensitive code; clear "genuine" or "not found".                                        |
| Record cash (committee) | 1 sign in, 2 drive, 3 Record cash, 4 form, 5 submit: **5**                                       | States that a second member must approve.                                                     |
| Approve                 | 1 sign in, 2 drive, 3 Approve, 4 confirm in a dialog: **4**                                      | The dialog says it cannot be undone.                                                          |

## Heuristics

| #   | Heuristic                              | What the product does                                                                                                                                                              | Evidence                                                          |
| --- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 1   | Visibility of system status            | Payment has three visible states; the meter separates received from promised; the ledger says "Reconciled"; the offline bar appears at once; the demo bar says the data is shared. | `payment-waiting`, `payment-confirming`, `payment-paid`, `ledger` |
| 2   | Match with the real world              | Words people use: pledge, harambee, till, treasurer. KES with thousands separators. Dates as "Sun, 20 Dec 2026".                                                                   | `drive`                                                           |
| 3   | User control and freedom               | A pledge can be taken back (and the stored details erased); back works everywhere; the approve dialog can be cancelled. Spending cannot be undone, and says so before the click.   | `approve-dialog`, `pledge-made`                                   |
| 4   | Consistency                            | One button style per importance; one status shape set; the same card pattern on every desk section.                                                                                | `desk-treasurer`                                                  |
| 5   | Error prevention                       | Whole shillings only; per-payment cap shown beside the field; a recorder cannot approve (the button is absent, with the reason); a closed drive offers no pay button.              | `pledge-errors`, `desk-approver`                                  |
| 6   | Recognition rather than recall         | The desk lists what is waiting for _you_; the pledge page shows what is still to pay.                                                                                              | `desk-list`                                                       |
| 7   | Flexibility and efficiency             | Pay now from a pledge fills the amount left; phone number accepts three formats; keyboard order follows reading order.                                                             | `pay`                                                             |
| 8   | Aesthetic and minimal design           | One accent colour, one serif for headings, system sans for text. Long ledgers collapse after 12 entries; paid pledges collapse on the desk.                                        | `ledger`, `desk-treasurer`                                        |
| 9   | Help recognise and recover from errors | Every error says what happened and what to do; trigger errors are translated; a gateway outage says "we do not know yet; do not pay again".                                        | `pledge-errors`, `payment-waiting`                                |
| 10  | Help and documentation                 | The demo bar's "Try this" lists a seven-step path; hints sit under fields; "Unverified organiser" is shown on every drive.                                                         | `home-details`                                                    |

## States designed

Loading, empty (no drives, no entries, nothing waiting), error with retry, offline, locked (idle), forbidden (404 for
non-members), not found, drive closed, drive held, payment waiting, confirming, paid, failed with reason, needs review,
late success, partly paid pledge, reconciled and not reconciled ledger, update available. Screenshots exist for the
ones that can be reached from a clean demo; the rest are covered by tests that assert the text.

## Content design

- Plain, short sentences; no jargon on public pages ("promised, not yet paid", not "outstanding commitments").
- Every number has its unit beside it and never breaks across lines at 320 and 360 px (`e2e/a11y.spec.ts`, figure-break test).
- Money verbs are specific: "Record it, for approval", "Propose it, for approval", "Send the prompt for KES 1,000".
- All user-visible text lives in `web/src/strings.ts`.

## Forms

Labels above fields; hints below; each error sits under its field (announced with `role="alert"`) and focus moves to
the first field in error. `inputmode="numeric"` on the PIN, `inputmode="tel"` and `autocomplete="tel-national"` on the
phone (off in the sandbox, which does not prefill), `autocomplete="current-password"` on the PIN so a password
manager can fill it. Submit buttons disable while sending to stop double submits, and the server is idempotent as well.

## Not made from a template

- [x] A product-specific visual idea: the received (solid) versus promised (hatched) meter, used on every screen that shows a drive.
- [x] A type pairing chosen for the content (a book serif for headings, a monospaced face for figures so columns align).
- [x] A palette with a meaning (green for money received, amber for caution), checked for contrast in both themes (`docs/evidence/contrast.md`).
- [x] Copy written for this domain, not placeholder text.
- [x] Light and dark designed separately, not inverted.
- [x] No stock illustration, no gradient hero, no icon pasted beside every heading.

## Problems found and fixed during review

1. Receipt page scrolled sideways at 320 and 360 px: `<dl>` now stacks under 30 rem.
2. Home page shifted by 0.69 CLS when the demo bar appeared: slot reserved.
3. The ledger table squashed its labels on a phone: tables stack under 40 rem with labels.
4. A small "KES" beside a big figure falsely tripped the first figure-break test: lines are now counted by vertical overlap.
5. A keyboard-only walkthrough showed focus staying on the page body after a pledge was saved, because the new heading arrives with the data and the focus call ran before it existed. `useTitle` now waits for the heading (`e2e/keyboard.spec.ts`).

## Keyboard

`e2e/keyboard.spec.ts` completes a pledge with Tab, typing and Enter only (the native date field is filled directly because its segment order depends on the browser's locale) and records the focus order of the drive page in `docs/evidence/keyboard-order.txt`. Focus lands on the page heading on load, then runs Pay now, Pledge, Public ledger, Report this drive, then wraps to the skip link, header links and the demo bar. Other flows were checked by the e2e specs through role and label selectors, which only work when the controls are reachable and named; they are not a full keyboard walkthrough.

## Not reviewed

Real devices, a screen reader, and users. See the owner checklist in `ACCEPTANCE.md`.
