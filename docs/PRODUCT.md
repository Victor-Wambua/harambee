# Harambee: product

## The problem

In Kenya a harambee is a community fundraising drive: a school bursary, a medical bill, a funeral, a church building.
Today most run on a WhatsApp group, a notebook and one person's phone. Three things go wrong, again and again:

1. **Pledges are promises, but they get counted as money.** The total announced at the meeting is not the money in the account.
2. **One person holds the money.** There is no rule that a second person must agree before cash counts or is spent.
3. **Nobody can check.** Contributors never see where their money went, so trust runs on reputation alone.

## Who it is for

| Person                                                                           | What they need                                                                                  |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **Contributor** (public, no account)                                             | See the drive, promise an amount, pay by M-Pesa prompt, get a receipt, check where money went.  |
| **Committee member** (four roles: chair, treasurer, secretary, second signatory) | Record cash, propose spending, approve what someone else recorded or proposed, close the drive. |
| **The owner of the demo** (operator)                                             | Reset the shared demo. Nothing else.                                                            |

Harambee does not hold money. Contributors pay the organiser's own till or number through an M-Pesa prompt that goes
through a payment gateway; Harambee records what the gateway says and keeps the books.

## What it does

- **Drives.** A title, a purpose, a target, a deadline, where the money goes (till or number) and a four-person committee.
- **Pledges.** A promise with a date. The public page shows _received_ (solid) and _promised, not yet paid_ (hatched) apart. A pledge is never money.
- **Contributions.** An M-Pesa prompt for any amount, optionally against a pledge. A payment counts only when the gateway says it succeeded and a receipt exists.
- **Cash.** The treasurer records cash; a different member, never the recorder or counter, approves it before it counts.
- **Spending.** One member proposes, a different one approves. Spending can never exceed the balance.
- **Closing.** The chair proposes, a different member approves. The remaining balance must be given a destination, so nothing is left unaccounted for.
- **Public ledger.** Every entry in order with a running balance, a "reconciled" line proving the balance equals received minus spent, a CSV download, and a final report once closed.
- **Receipts.** A signed receipt page with a verify code anyone can check.

## The rules that make it trustworthy

1. Amounts are whole shillings. No decimals anywhere.
2. The ledger is append-only. Nothing is edited or deleted; a mistake is a new entry.
3. The balance can never go below zero.
4. Nobody approves their own entry. Cash, spending and closing each need a second person.
5. A closed drive accepts nothing.
6. A pledge fulfils up to its amount; anything above is a gift, and nothing is lost.
7. The public page and ledger never show a phone number; contributors appear as a short code or by a name they chose to show.

Rules 2 to 5 are enforced by database triggers, not only by the service code, so a bug in a route cannot break them.

## Scope

In scope: the above. Out of scope for v0.1: refunds, SMS reminders sent by Harambee (the treasurer gets a drafted
message to send themselves), multiple currencies, organiser identity verification, a mobile app store build.

## Success looks like

- A first-time contributor can pledge and pay in under 3 minutes on a phone, with no account.
- A committee can run a drive end to end with every step visible to the public.
- A reviewer can see in the ledger why the balance is what it is.

## Honest limits

- The organiser is **not verified**. The page says so on every drive.
- The 6-digit PIN is a convenience for a shared-phone context, not strong authentication (see THREATS.md).
- Two committee members who agree can still spend the money badly. The product makes that visible; it cannot prevent collusion.
