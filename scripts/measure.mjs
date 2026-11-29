// Lab measurements on the mobile profile: 4x CPU slowdown and Slow 4G (1.6 Mbit/s, 150 ms), against the local Worker.
// Reports first-load bytes, LCP, CLS, an INP proxy (the slowest tap-to-next-paint while pledging) and the offline reload.
// These are lab numbers on this machine, not field data. Run: npm run measure
import { gzipSync } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const BASE = 'http://localhost:8791';
const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM || process.env.CHROME_PATH || undefined,
});
const drives = (await (await fetch(`${BASE}/api/pub/drives`)).json()).data;
const open = drives.find((d) => d.status === 'open').id;
const out = { profile: 'mobile: 390x844, 4x CPU, Slow 4G (1.6 Mbit/s down, 750 kbit/s up, 150 ms)', pages: {} };

async function profile(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  return cdp;
}

for (const [name, path] of [
  ['home /', '/'],
  ['drive page /d/<id>', `/d/${open}`],
  ['public ledger /d/<id>/ledger', `/d/${open}/ledger`],
  ['sign-in /sign-in', '/sign-in'],
]) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'block',
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();
  const cdp = await profile(page);
  let bytes = 0;
  const reqs = [];
  cdp.on('Network.loadingFinished', (e) => (bytes += e.encodedDataLength));
  page.on('requestfinished', (r) => reqs.push(new URL(r.url()).pathname));
  await page.addInitScript(() => {
    window.__v = { lcp: 0, cls: 0, events: [] };
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (window.__v.lcp = e.startTime))).observe({
      type: 'largest-contentful-paint',
      buffered: true,
    });
    new PerformanceObserver((l) =>
      l.getEntries().forEach((e) => !e.hadRecentInput && (window.__v.cls += e.value)),
    ).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__v.events.push(e.duration))).observe({
      type: 'event',
      durationThreshold: 16,
      buffered: true,
    });
  });
  const t0 = Date.now();
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  const ready = Date.now() - t0;
  await page.waitForTimeout(500);
  const v = await page.evaluate(() => window.__v);
  out.pages[name] = {
    lcp_ms: Math.round(v.lcp),
    cls: Number(v.cls.toFixed(4)),
    transfer_kb: Number((bytes / 1024).toFixed(1)),
    requests: reqs.length,
    networkidle_ms: ready,
  };
  if (path.startsWith('/d/') && !path.endsWith('ledger')) {
    // INP proxy: open the pledge form, fill it and submit it with the CPU slowed; the slowest interaction is reported.
    await page.getByRole('link', { name: 'Pledge' }).click();
    await page.getByLabel('Amount (KES)').fill('1500');
    await page.getByLabel('I will pay by').fill(new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10));
    await page.getByLabel('Your M-Pesa number').fill('0722 000 111');
    await page.getByRole('button', { name: 'Make my pledge' }).click();
    await page.getByRole('heading', { level: 1, name: 'Your pledge is recorded' }).waitFor({ timeout: 30000 });
    await page.waitForTimeout(800);
    const ev = await page.evaluate(() => window.__v.events);
    out.pages[name].inp_proxy_ms = ev.length ? Math.round(Math.max(...ev)) : 0;
    out.pages[name].interactions_measured = ev.length;
  }
  await ctx.close();
}

{
  // Offline: load once with the service worker, cut the network, reload.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/d/${open}`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await ctx.setOffline(true);
  const t0 = Date.now();
  await page.reload();
  await page.getByRole('link', { name: 'Harambee: Home' }).waitFor();
  out.offline_reload = {
    shell_visible_ms: Date.now() - t0,
    offline_notice: await page
      .getByText('You are offline.')
      .first()
      .waitFor({ timeout: 5000 })
      .then(
        () => true,
        () => false,
      ),
  };
  await ctx.close();
}

// Build sizes (gzipped, as a CDN would send them).
const dir = 'dist/web/assets';
const sizes = {};
for (const f of readdirSync(dir)) sizes[f] = gzipSync(readFileSync(`${dir}/${f}`)).length;
const html = gzipSync(readFileSync('dist/web/index.html')).length;
const js = Object.entries(sizes)
  .filter(([f]) => f.endsWith('.js'))
  .reduce((a, [, n]) => a + n, 0);
const css = Object.entries(sizes)
  .filter(([f]) => f.endsWith('.css'))
  .reduce((a, [, n]) => a + n, 0);
out.build_gzip_bytes = { shell_js: js, css, html, first_load_total_estimate: js + css + html };
mkdirSync('docs/evidence', { recursive: true });
writeFileSync('docs/evidence/perf.json', `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(out, null, 2));
await browser.close();
