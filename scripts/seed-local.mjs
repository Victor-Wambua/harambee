// Puts a local run (wrangler dev) back to the sample drives, through the operator reset. A deployed Worker does this by
// itself in its first cron run; `wrangler dev` does not run cron triggers, so local runs and tests call this.
// Usage: node scripts/seed-local.mjs [base-url]   (default http://localhost:8791, token from .dev.vars)
import { existsSync, readFileSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:8791';
const file = existsSync('.dev.vars') ? '.dev.vars' : '.dev.vars.example';
const token = /^OPERATOR_TOKEN=(.+)$/m.exec(readFileSync(file, 'utf8'))?.[1]?.trim();
if (!token) throw new Error('OPERATOR_TOKEN is not set in .dev.vars');
const res = await fetch(`${base}/api/operator/reset`, {
  method: 'POST',
  headers: { 'X-Operator-Token': token, 'Content-Type': 'application/json' },
  body: '{}',
});
const body = await res.json();
if (!res.ok) throw new Error(`reset failed: ${res.status} ${JSON.stringify(body)}`);
console.log(`Seeded ${body.data.drives} sample drives at ${base}`);
