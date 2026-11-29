# Changelog

All notable changes to this project are written here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] - 2026-11-29

First release. Built and tested; not yet deployed (the live link appears after the owner deploys it).

### Added

- Drives with a title, purpose, target, deadline, a four-person committee and the organiser's own till or number.
- A public drive page: received against promised (drawn as two different things), committee, recent contributions
  (anonymous unless the contributor chose a name), an "unverified organiser" notice and a report action.
- Pledges (a promise, not money) and M-Pesa prompts through the owner's mpesa-gateway, with idempotent creates, a
  "confirming" state, late and unclear results sent to a person, and a sandbox mode behind an acknowledgement.
- Cash entries, spending and closing that need a different committee member, enforced by database triggers as well as by
  the service, with approval races covered by tests.
- An append-only double-entry ledger that reconciles by construction, a public ledger page, a CSV export that cannot be
  turned into a formula, and a final report when a drive closes.
- Receipts with HMAC verify codes, a receipt checker, and erase paths for pledgers and contributors.
- A committee desk, draft reminders (never sent), an operator page, a nightly demo reset and 30-day retention of numbers.
- An installable PWA with light and dark palettes, print styles, forced-colours support and an offline shell.

### Known gaps

See the roadmap in the README: offline entry for the treasurer, inviting or changing committee members, a downloadable
report, passkeys instead of PINs, hash-chained ledger entries, Kiswahili strings.
