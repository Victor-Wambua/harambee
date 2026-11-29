// Renders docs/social-preview.png (1280x640) from a small HTML page with the app's own palette. System fonts only.
// The card shows the received-versus-promised meter, the idea the product is built around. Invented figures.
import { chromium } from '@playwright/test';

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;width:1280px;height:640px;background:#f4f0e6;color:#1a1d19;font:28px/1.4 system-ui,sans-serif;display:flex;align-items:center;justify-content:center;gap:76px}
  .card{width:440px;background:#fffdf7;border:3px solid #1a1d19;border-radius:18px;padding:36px 36px 32px;box-shadow:10px 10px 0 #1d5a3b}
  .s{font-size:19px;letter-spacing:.1em;text-transform:uppercase;color:#484d44;margin:0 0 6px}
  .n{font:700 32px/1.2 "Iowan Old Style","Palatino Linotype",Georgia,serif;margin:0 0 22px}
  .p{font:700 72px/1 "Iowan Old Style","Palatino Linotype",Georgia,serif;margin:0}
  .p small{font:700 28px system-ui;color:#484d44;letter-spacing:.06em;margin-right:8px}
  .o{font-size:22px;color:#484d44;margin:6px 0 20px}
  .m{height:26px;border:3px solid #1a1d19;border-radius:6px;background:#fffdf7;position:relative;overflow:hidden}
  .m i{position:absolute;left:0;top:0;bottom:0;width:17%;background:#1d5a3b}
  .m b{position:absolute;left:17%;top:0;bottom:0;width:9%;background:repeating-linear-gradient(135deg,#1d5a3b 0 3px,#fffdf7 3px 8px)}
  .k{display:flex;gap:26px;font-size:20px;color:#484d44;margin-top:12px}
  h1{font:700 92px/1.02 "Iowan Old Style","Palatino Linotype",Georgia,serif;margin:0 0 22px}
  p.l{font-size:32px;color:#484d44;margin:0 0 30px;max-width:560px}
  .b{display:inline-block;background:#1d5a3b;color:#fff;font-weight:700;padding:14px 28px;border-radius:10px;font-size:26px}
</style></head><body>
  <div class="card"><p class="s">School fees</p><p class="n">Mwangaza bursary fund (demo)</p>
    <p class="p"><small>KES</small>26,000</p><p class="o">received of KES 150,000</p>
    <div class="m"><i></i><b></b></div>
    <div class="k"><span>Received</span><span>Promised, not yet paid</span></div></div>
  <div><h1>Harambee</h1><p class="l">Pledges, M-Pesa contributions, a two-person spending rule and a public ledger.</p><span class="b">Demo, mock payment service</span></div>
</body></html>`;

const browser = await chromium.launch({
  executablePath: process.env.PW_CHROMIUM || process.env.CHROME_PATH || undefined,
});
const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
await page.setContent(html);
await page.screenshot({ path: 'docs/social-preview.png' });
await browser.close();
console.log('Saved docs/social-preview.png');
