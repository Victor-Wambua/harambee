// The Worker's cron job (which seeds the sample drives on a deployment) does not run under `wrangler dev`, so the
// end-to-end run puts the sample drives in place through the operator reset. No gateway is involved.
export default async function globalSetup() {
  const res = await fetch('http://localhost:8791/api/operator/reset', {
    method: 'POST',
    headers: { 'X-Operator-Token': 'dev-operator-token-change-me', 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!res.ok) throw new Error(`seeding the sample drives failed: ${res.status}`);
}
