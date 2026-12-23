import { gzipSync } from 'node:zlib'
import { readFileSync, writeFileSync } from 'node:fs'
if (process.argv[2] === 'emit') {
   const n = Number(process.argv[3]), blob = readFileSync('/tmp/probe.b64', 'utf8')
   for (let i = n * 10; i < n * 10 + 10; i++) { const part = blob.slice(i * 3500, (i + 1) * 3500); if (part) console.log(`::notice title=P${String(i).padStart(3, '0')}::${part}`) }
   process.exit()
}
process.on("uncaughtException", e => { console.log(`::error title=ERR::${String(e.stack || e).replace(/\n/g, " | ").slice(0, 1500)}`); process.exit(1) })
const { launchChromium } = await import('./browser.mjs')
const out = {}, browser = await launchChromium()
try {
   const page = await browser.newPage()
   page.on('response', async r => {
      const u = new URL(r.url())
      if (!/fdownloader\.net$/.test(u.hostname) || /\.(png|css|svg|ico|woff2?)$/.test(u.pathname) || u.pathname.startsWith('/cdn-cgi/')) return
      const body = await r.text().catch(() => '')
      out[`${Object.keys(out).length}_${u.pathname.split('/').pop() || 'root'}`] = { url: r.url(), method: r.request().method(), post: r.request().postData(), status: r.status(), body }
   })
   await page.goto('https://fdownloader.net/en', { waitUntil: 'domcontentloaded', timeout: 40000 })
   await page.waitForSelector('#s_input, input[name="q"]', { timeout: 25000 }).catch(() => {})
   out.dom = { title: await page.title(), body: await page.content() }
   const box = page.locator('#s_input, input[name="q"]').first()
   if (await box.count()) {
      await box.fill(process.env.FB_URL); await box.press('Enter')
      await page.waitForTimeout(20000)
      out.after = { title: await page.title(), body: await page.content() }
   }
} finally { await browser.close(); writeFileSync('/tmp/probe.b64', gzipSync(JSON.stringify(out), { level: 9 }).toString('base64')) }
