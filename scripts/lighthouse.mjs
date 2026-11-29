// Lighthouse (mobile preset, its default throttling) against the local Worker, for the public pages. Writes
// docs/evidence/lighthouse.json. Lab numbers on this machine, not field data. Run: npm run lighthouse
import { mkdirSync, writeFileSync } from 'node:fs';
import { launch } from 'chrome-launcher';
import lighthouse from 'lighthouse';

const BASE = 'http://localhost:8791';
const drives = (await (await fetch(`${BASE}/api/pub/drives`)).json()).data;
const open = drives.find((d) => d.status === 'open').id;
const closed = drives.find((d) => d.status === 'closed').id;
const pages = [
  ['home', '/'],
  ['drive', `/d/${open}`],
  ['ledger', `/d/${open}/ledger`],
  ['ledger-closed', `/d/${closed}/ledger`],
  ['verify', '/verify'],
  ['sign-in', '/sign-in'],
];

const chrome = await launch({
  chromePath: process.env.PW_CHROMIUM || process.env.CHROME_PATH,
  chromeFlags: ['--headless=new', '--no-sandbox'],
});
const out = {
  tool: 'lighthouse',
  preset: 'mobile (default)',
  note: 'lab run on a developer machine against a local Worker',
  pages: {},
};
for (const [name, path] of pages) {
  const r = await lighthouse(`${BASE}${path}`, {
    port: chrome.port,
    output: 'json',
    logLevel: 'error',
    onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
  });
  const lhr = r.lhr;
  const cat = (k) => Math.round((lhr.categories[k].score ?? 0) * 100);
  out.pages[name] = {
    performance: cat('performance'),
    accessibility: cat('accessibility'),
    best_practices: cat('best-practices'),
    seo: cat('seo'),
    lcp_ms: Math.round(lhr.audits['largest-contentful-paint'].numericValue),
    cls: Number(lhr.audits['cumulative-layout-shift'].numericValue.toFixed(4)),
    tbt_ms: Math.round(lhr.audits['total-blocking-time'].numericValue),
    failed: Object.values(lhr.audits)
      .filter((a) => a.score !== null && a.score < 1 && a.scoreDisplayMode === 'binary')
      .map((a) => a.id),
  };
  console.log(name, JSON.stringify(out.pages[name]));
}
await chrome.kill();
mkdirSync('docs/evidence', { recursive: true });
writeFileSync('docs/evidence/lighthouse.json', `${JSON.stringify(out, null, 2)}\n`);
