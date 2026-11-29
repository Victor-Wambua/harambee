# Security

## Reporting a problem

Please report a vulnerability privately through GitHub: **Security** tab, then **Report a vulnerability**
(<https://github.com/Victor-Wambua/harambee/security/advisories/new>). Do not open a public issue for it.

Include what you did, what you expected and what happened. You will get a reply when the maintainer has read it. There is
no bounty and no service-level promise: this is a portfolio project maintained by one person.

## Scope

In scope: the Worker code, the database schema and triggers, the web app, and the way secrets are handled in this repository.

Out of scope: the mpesa-gateway itself (a separate project), Cloudflare, Safaricom, and anything that needs real money or
real personal data. The demo is a shared, synthetic, nightly-reset deployment.

## Design in one paragraph

Harambee never holds money. Committee rules (two different members, never below zero, nothing in a closed drive) are enforced
in the database as well as in the service. PINs are stored as salted PBKDF2 hashes over a pepper that lives in a Worker secret;
contributors have no account. See `docs/THREATS.md` for the threat model and the residual risks, including that a PIN is a weak
secret and that two colluding committee members can approve anything.
