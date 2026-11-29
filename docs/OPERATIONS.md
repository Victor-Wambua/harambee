# Operations

Harambee is **deploy-ready, not deployed** by the builder. Nothing was created on Cloudflare or at the gateway from
this repository's work. The lead or owner deploys with the steps below.

## What it needs from the payment gateway

One merchant **secret key** (not a publishable key) with permission to **create payments** and **read payments**. A
secret key is capped by the gateway at **KES 150,000 per payment**; Harambee enforces the same cap and tells the
contributor to pay in parts above it.

| Deployment                       | `GATEWAY_URL` (a variable in `wrangler.jsonc`)                                       | Use                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| default (`harambee`)             | the **mock** gateway, `https://mpesa-gateway.victorwambua004.workers.dev`            | public demo; no real money, no real phone prompt                    |
| `--env sandbox` (`harambee-sbx`) | the **Safaricom sandbox** gateway, `https://gateway-sbx.victorwambua004.workers.dev` | opt-in, a real prompt on a registered test phone, flat KES 1 charge |

The key for each deployment is a different key, issued by the matching gateway.

## Names

Secrets (set with `wrangler secret put`):

| Name                 | Needs                    | Purpose                                                            |
| -------------------- | ------------------------ | ------------------------------------------------------------------ |
| `GATEWAY_SECRET_KEY` | the key above            | create and read payments                                           |
| `SESSION_SECRET`     | 32+ characters           | sign session cookies                                               |
| `PIN_PEPPER`         | 16+ characters           | peppers every PIN hash                                             |
| `DATA_SECRET`        | 32+ characters           | encrypts the phone on a contribution; keys contributor short codes |
| `SIGNING_SECRET`     | 32+ characters           | signs drive, pledge and receipt ids                                |
| `OPERATOR_TOKEN`     | 16+ characters, optional | demo reset; if unset, the operator routes do not exist             |

Variables (in `wrangler.jsonc`, not secret): `GATEWAY_URL`, `DEMO_MODE` (`"true"` for the shared demo), `IDLE_LOCK_SECONDS` (180).

Generate each secret with `openssl rand -base64 36`. Never reuse one across the default and sandbox deployments.
Changing `SIGNING_SECRET` breaks every existing link; changing `PIN_PEPPER` locks every committee member out.

## Deploy steps (default / mock demo)

```bash
npm ci
npx wrangler d1 create harambee            # copy the printed database_id into wrangler.jsonc
npx wrangler d1 migrations apply DB --remote
npx wrangler d1 execute DB --remote --file seed/demo.sql   # six invented committee users
npx wrangler secret put GATEWAY_SECRET_KEY # then SESSION_SECRET, PIN_PEPPER, DATA_SECRET, SIGNING_SECRET, OPERATOR_TOKEN
npm run build
npx wrangler deploy
```

Within a minute the cron seeds two sample drives and the demo is usable. The demo resets once per Nairobi day.

## Deploy steps (sandbox)

Same, with `--env sandbox`, the database `harambee-sbx`, its own `database_id`, and a key from the sandbox gateway:

```bash
npx wrangler d1 create harambee-sbx
npx wrangler d1 migrations apply DB --remote --env sandbox
npx wrangler d1 execute DB --remote --env sandbox --file seed/demo.sql
npx wrangler secret put GATEWAY_SECRET_KEY --env sandbox   # and the other secrets
npm run build && npx wrangler deploy --env sandbox
```

The sandbox gateway charges a flat KES 1 and does not prefill the phone number; the page says so before the prompt is sent.

## Demo PINs

The seeded committee PINs are public by design and listed in `worker/demo.ts` (invented people, nothing real). A real
deployment must not run the seed; create users with your own process.

## Checks after deploy

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://<worker-host>/            # 200
curl -s https://<worker-host>/api/health                                    # {"ok":true,...}
```

Then run the guided path on the banner's Details panel: pledge, pay, receipt, approve cash, propose and approve spending.

## Retention, export, delete

| Data                                           | Kept                           | Then                      |
| ---------------------------------------------- | ------------------------------ | ------------------------- |
| Encrypted phone on a contribution              | until it settles, at most 2 h  | cleared                   |
| Phone hash on a contribution                   | 24 h                           | cleared                   |
| Hash and masked number on pledges and payments | 30 days after the drive closes | cleared                   |
| Ledger, receipts, approvals, audit log         | for the life of the drive      | the record is the product |

A contributor can withdraw a pledge and erase their stored number from the pledge page. Committee members export the
ledger as CSV from the public ledger page. The retention job runs in the cron (`worker/services/retention.ts`).

## Undo

Delete the Worker and the D1 database from the Cloudflare dashboard, or `npx wrangler delete` and
`npx wrangler d1 delete harambee`. Nothing else was created outside this repository.

## Rate limits

See `worker/lib/ratelimit.ts` (`LIMITS`). Notable: 5 payment requests per phone per 10 minutes (mirrors the gateway), 5 failed
PINs lock a user with doubling back-off, 5 new drives per user per hour.

## The deployed demo (recorded by the lead, 2026-11-29)

- Worker `harambee` at `https://harambee.victorwambua004.workers.dev`, D1 database `harambee`.
- A gateway secret key for this app was created by the lead in the mock gateway's `api_keys` table (label "Harambee demo secret
  key") and stored only as this Worker's `GATEWAY_SECRET_KEY` secret. The value is not recorded anywhere else.
- **No Cron Trigger is active.** The Cloudflare free plan allows 5 per account and the account was already at 5 across the
  gateways, KioskPay and Pay Link, so the schedule in `wrangler.jsonc` was refused (error 10072). Effects: the nightly demo
  reset and the retention job do not run, and a payment nobody is watching does not settle. The sample drives were seeded
  by calling `POST /api/operator/reset` once. Fix: use a Workers Paid plan, or free a trigger on another Worker.
