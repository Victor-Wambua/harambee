# Harambee

**[Live demo](#live-demo)** · **[Source](https://github.com/Victor-Wambua/harambee)** · **[Case study](docs/CASE-STUDY.md)**

Fundraising drives with pledges, M-Pesa contributions, a two-person spending rule and a public ledger.

<p>
<img src="docs/screenshots/drive-390-light.png" width="210" alt="A drive page on a phone: KES 26,000 received of KES 150,000, with a bar showing received and promised amounts apart">
<img src="docs/screenshots/payment-confirming-390-light.png" width="210" alt="The payment screen saying Confirming while the gateway verifies the payment">
<img src="docs/screenshots/ledger-390-light.png" width="210" alt="The public ledger with a running balance and a Reconciled line">
<img src="docs/screenshots/desk-approver-390-dark.png" width="210" alt="The committee desk in dark mode, showing an entry waiting for a second member to approve">
</p>

## Live demo

The live link appears here once the demo is deployed (a shared demo on Cloudflare Workers that resets every night and uses a mock payment service, so no real money or phone is involved). Until then, the screenshots in [`docs/screenshots/`](docs/screenshots) walk through every screen at nine widths in light and dark, and you can run it locally in two commands (below).

## How it works

A pledge is a promise. Money only counts when the payment gateway says it succeeded, and cash, spending and closing only count when a second committee member agrees.

```mermaid
flowchart LR
  C[Contributor] -->|pledge| P[(Pledges: promises)]
  C -->|pay: M-Pesa prompt| W[Worker + D1]
  W -->|create payment, idempotency key| G[Payment gateway]
  G -->|payment.status| W
  W -->|only on success + receipt| L[(Ledger: append-only)]
  T[Treasurer] -->|records cash| A{Second member approves?}
  A -->|yes| L
  S[Proposer] -->|proposes spending| A
  L --> V[Public ledger, CSV, receipts]
```

Money rules live in the database as triggers as well as in the code: no editing the ledger, no negative balance, no
self-approval, nothing into a closed drive, no "paid" entry without a succeeded payment.

## Run locally

Needs Node 22 or later. No account, no secrets, no network: a stub stands in for the gateway.

```bash
npm ci
npm run e2e:stub &          # the gateway stub on 127.0.0.1:8788
npm run dev                 # builds the app, migrates and seeds a local database, serves http://localhost:8790
npm run seed:local          # puts the two sample drives in place (the cron does this on a deployment)
```

Sign in as a committee member with a demo PIN from [`worker/demo.ts`](worker/demo.ts) (invented people, public PINs).

## Tests

```bash
npm run check               # lint, format, types, unit and integration tests
npm run coverage            # domain coverage
npm run test:e2e            # Playwright against a local Worker and the stub
npm run screenshots         # regenerates docs/screenshots
npm run measure             # 4x CPU, Slow 4G, offline
npm run lighthouse
```

143 unit tests (with fast-check properties), 162 integration tests in the Workers runtime, 18 end-to-end specs. CI never
calls a live gateway.

## Verified and not verified

| Claim                                                                                 | Status                                                                      | Evidence                                                               |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Money rules hold (no self-approval, no negative pot, append-only, closed drive)       | Verified                                                                    | `test/two-person.test.ts`, `test/schema.test.ts`, `test/model.test.ts` |
| Payments: duplicates, late success, unreachable gateway                               | Verified                                                                    | `test/payments.test.ts`, `test/unreachable.test.ts`                    |
| Domain coverage                                                                       | 100 % statements, 99.25 % branches                                          | `npm run coverage`                                                     |
| axe: no serious or critical issues, every view, 320 and 1440 px, both themes          | Verified                                                                    | [`docs/evidence/axe.json`](docs/evidence/axe.json)                     |
| Lighthouse mobile, six pages                                                          | 100 / 100 / 100 / 100 (lab)                                                 | [`docs/evidence/lighthouse.json`](docs/evidence/lighthouse.json)       |
| Shell JS 32 KB gzip; first load about 37 KB; CLS 0 to 0.03; interaction 56 ms (proxy) | Verified (lab, 4x CPU, Slow 4G)                                             | [`docs/evidence/perf.json`](docs/evidence/perf.json)                   |
| Works offline after the first visit                                                   | Verified in Chromium                                                        | `e2e/pwa.spec.ts`                                                      |
| Firefox and WebKit                                                                    | Core flow in CI only                                                        | [CI `engines` job](.github/workflows/ci.yml)                           |
| Real phones, tablets, screen readers                                                  | **Not verified**                                                            | owner checklist in [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md)          |
| A real M-Pesa prompt                                                                  | **Not verified** here (mock gateway only; sandbox deployment is documented) | [`docs/OPERATIONS.md`](docs/OPERATIONS.md)                             |

## When something fails

| Failure                                                     | What the person sees                                                                                                                            | What the system does                                                 |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Gateway unreachable when paying                             | "We could not reach the payment service, so we do not know if a prompt was sent." with advice to keep any M-Pesa message and tell the committee | Outcome unknown; the cron re-checks and settles or fails it          |
| Contributor closes the page mid-payment                     | Their receipt link works later                                                                                                                  | The cron finishes the check; no double charge (same idempotency key) |
| Wrong PIN, no money, cancelled, timed out                   | The reason, in plain words, and a retry button                                                                                                  | Payment marked failed with the reason; nothing enters the ledger     |
| Result arrives twice                                        | Nothing visible                                                                                                                                 | The second is ignored                                                |
| Approved after the time ran out, or the two checks disagree | "Needs review"                                                                                                                                  | Held; never applied automatically; the committee sees it             |
| Payment succeeds after the drive closed                     | Held for review                                                                                                                                 | Refused by a database trigger; never counted                         |
| Two members approve at once                                 | One succeeds; the other is told it was already decided                                                                                          | Unique approval per item rolls the second back                       |
| Spending above the balance                                  | "You cannot spend more than has been received"                                                                                                  | Refused by service and trigger                                       |
| Offline                                                     | A bar says so; the last view is shown                                                                                                           | Nothing is sent until back online                                    |
| Idle on a shared phone                                      | The screen locks and asks for the PIN                                                                                                           | Session kept 12 h at most                                            |
| Update available                                            | A bar offers a reload                                                                                                                           | The service worker waits; no surprise reload                         |

## Limits

- The organiser is unverified; every drive says so.
- Committee sign-in uses a 6-digit PIN with lockout. This is weaker than a passkey ([`docs/THREATS.md`](docs/THREATS.md)).
- Two colluding members can still spend the pot; the product makes it public, not impossible.
- Whole shillings only. KES 150,000 per payment on the secret key.
- No refunds, no SMS sending by Harambee, no organiser verification.

## Roadmap

Passkey or one-time-code sign-in; refunds as ledger entries; reminders sent through an SMS provider; Firefox and WebKit on every spec; real-device testing.

## Documents

[Product](docs/PRODUCT.md) · [Decisions](docs/DECISIONS.md) · [Threat model](docs/THREATS.md) · [Operations](docs/OPERATIONS.md) · [UX review](docs/UX-REVIEW.md) · [Acceptance](docs/ACCEPTANCE.md) · [Case study](docs/CASE-STUDY.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## Licence

[MIT](LICENSE).
