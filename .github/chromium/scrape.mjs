import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { scrapeWithChromium } from './browser.mjs'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))

const fixture = `<!doctype html><html><head><meta charset="utf-8"><title>ROCCKY Chromium smoke</title><meta name="description" content="Local fixture"></head><body><h1>Chromium siap</h1><a href="/target">Target lokal</a><img alt="pixel" src="/pixel.png"><script>setTimeout(() => { const p = document.createElement('p'); p.id = 'ready'; p.textContent = 'JavaScript aktif'; document.body.append(p) }, 50)</script></body></html>`
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pS8AAAAASUVORK5CYII=', 'base64')
const args = argv => {
   const options = { screenshot: true, output: 'artifacts/chromium', timeoutMs: 20000 }
   for (let i = 0; i < argv.length; i++) {
      const key = argv[i]
      if (key === '--smoke') options.smoke = true
      else if (key === '--allow-private') options.allowPrivate = true
      else if (key === '--no-screenshot') options.screenshot = false
      else if (key === '--help' || key === '-h') options.help = true
      else if (['--url', '--output', '--wait-for-selector', '--timeout'].includes(key)) {
         const value = argv[++i]
         if (!value || value.startsWith('--')) throw new Error(`Nilai ${key} diperlukan.`)
         if (key === '--url') options.url = value
         if (key === '--output') options.output = value
         if (key === '--wait-for-selector') options.waitForSelector = value
         if (key === '--timeout') { const number = Number(value); if (!Number.isInteger(number) || number < 1000 || number > 60000) throw new Error('--timeout harus 1000–60000 ms.'); options.timeoutMs = number }
      } else throw new Error(`Opsi tidak dikenal: ${key}`)
   }
   return options
}
const save = async (result, options) => {
   const output = resolve(repoRoot, options.output)
   await mkdir(output, { recursive: true })
   const { screenshot, ...data } = result
   await writeFile(resolve(output, 'result.json'), JSON.stringify(data, null, 2) + '\n')
   if (screenshot) await writeFile(resolve(output, 'screenshot.png'), screenshot)
   return data
}
export const runChromiumSmoke = async (options = {}) => {
   const server = createServer((request, response) => {
      if (request.url === '/pixel.png') { response.writeHead(200, { 'content-type': 'image/png' }); response.end(pixel); return }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(fixture)
   })
   await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done) })
   try {
      const url = `http://127.0.0.1:${server.address().port}/`
      const result = await scrapeWithChromium(url, { allowPrivate: true, waitForSelector: '#ready', screenshot: options.screenshot ?? true, timeoutMs: options.timeoutMs ?? 20000 })
      if (result.status !== 200 || result.title !== 'ROCCKY Chromium smoke' || !result.text.includes('JavaScript aktif') || !result.links.some(link => link.text === 'Target lokal') || !result.images.some(image => image.alt === 'pixel')) throw new Error('Chromium smoke gagal memvalidasi halaman lokal.')
      if (options.screenshot !== false && !result.screenshot?.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('Chromium tidak menghasilkan screenshot PNG.')
      if (options.output) await save(result, options)
      return result
   } finally { await new Promise(done => server.close(done)) }
}
const main = async () => {
   const options = args(process.argv.slice(2))
   if (options.help) { console.log('Usage: npm --prefix .github/chromium run smoke | npm --prefix .github/chromium run scrape -- --url <https://...> [--output artifacts/chromium] [--wait-for-selector css] [--timeout 20000] [--no-screenshot]'); return }
   if (options.smoke) { const data = await runChromiumSmoke(options); console.log(`Chromium smoke OK: ${data.status} ${data.title}`); return }
   if (!options.url) throw new Error('Gunakan --url <https://...> atau --smoke.')
   const data = await save(await scrapeWithChromium(options.url, options), options)
   console.log(`Chromium scrape OK: ${data.status ?? 'no status'} ${data.title || data.finalUrl} (${data.links.length} links, ${data.images.length} images)`)
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main().catch(error => { console.error(`[Chromium] ${error.code || error.name}: ${error.message}`); process.exitCode = 1 })
