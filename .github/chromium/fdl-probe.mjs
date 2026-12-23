import { gzipSync } from 'node:zlib'
import { readFileSync, writeFileSync } from 'node:fs'
if (process.argv[2] === 'emit') {
   const n = Number(process.argv[3]), blob = readFileSync('/tmp/probe.b64', 'utf8')
   for (let i = n * 10; i < n * 10 + 10; i++) { const part = blob.slice(i * 3500, (i + 1) * 3500); if (part) console.log(`::notice title=P${String(i).padStart(3, '0')}::${part}`) }
   process.exit()
}
process.on('uncaughtException', e => { console.log(`::error title=ERR::${String(e.stack || e).replace(/\n/g, ' | ').slice(0, 1500)}`); process.exit(1) })
const { launchChromium } = await import('./browser.mjs')
const out = {}, browser = await launchChromium()
const page = await browser.newPage()
page.on('response', async r => {
   const u = new URL(r.url())
   if (u.hostname !== 'fdown.vn' || !u.pathname.startsWith('/api/')) return
   const body = await r.text().catch(() => '')
   out[`${Object.keys(out).length}${u.pathname.replace(/\//g, '_')}`] = { url: r.url(), status: r.status(), headerNames: Object.keys(r.request().headers()), post: r.request().postData(), body }
})
await page.goto('https://fdown.vn/en', { waitUntil: 'domcontentloaded', timeout: 40000 })
await page.waitForTimeout(3000)
await page.fill('#fb-url', process.env.FB_URL); await page.click('#btn-download')
await page.waitForTimeout(20000)
out.result = { status: 0, body: await page.locator('#media-result').innerHTML().catch(() => ''), error: await page.locator('#form-error').innerText().catch(() => '') }
await browser.close()
writeFileSync('/tmp/probe.b64', gzipSync(JSON.stringify(out), { level: 9 }).toString('base64'))
