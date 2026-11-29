# Contributing

Small, boring changes are welcome. This is a portfolio project, so the bar is the one in `docs/ACCEPTANCE.md`.

## Run it

```bash
npm install
npm run dev          # builds the app, applies migrations and the seed, starts the Worker on http://localhost:8790
npm run stub         # in another terminal: a local stand-in for the payment gateway (nothing leaves your machine)
npm run seed:local   # makes the two sample drives (a deployed Worker does this itself in its first cron run)
```

## Before a pull request

```bash
npm run check        # lint, format check, typecheck, unit and integration tests
npm run build        # builds the app and dry-runs the Worker bundle
npm run test:e2e -- --project=phone
```

## Rules

- No real money, real phone numbers or real people anywhere: names, amounts and numbers are invented.
- Every change to a money rule needs a test that fails without it. The rules live in `migrations/` (triggers) and
  `worker/domain/` (pure functions); keep the two in agreement.
- Words belong in `web/src/strings.ts`. Plain sentences, no exclamation marks.
- No secrets in the repository. Example files hold fake values.
- Short, imperative commit messages.
