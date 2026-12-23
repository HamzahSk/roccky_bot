import { chromium } from 'playwright-core'
import { extract } from 'tar-fs'
import { spawnSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { access, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { createBrotliDecompress } from 'node:zlib'
import { validatePublicUrl } from '../../lib/scrapers/imagetools.js'

const timeout = value => Number.isInteger(Number(value)) && Number(value) >= 1000 && Number(value) <= 60000 ? Number(value) : 20000
const browserUrl = (value, allowPrivate) => {
   try { return validatePublicUrl(value, { allowPrivate }) }
   catch (error) { throw Object.assign(new Error(error.message), { code: 'CHROMIUM_BAD_INPUT', cause: error }) }
}
const safeText = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, max) : ''
const bundledLibraryPath = async () => {
   const entry = fileURLToPath(import.meta.resolve('@sparticuz/chromium'))
   const archive = join(dirname(dirname(dirname(entry))), 'bin', 'al2023.tar.br')
   const directory = join(tmpdir(), 'roccky-chromium-libs')
   await mkdir(directory, { recursive: true })
   try { await access(join(directory, 'lib', 'libnspr4.so')) }
   catch { await pipeline(createReadStream(archive), createBrotliDecompress(), extract(directory)) }
   return join(directory, 'lib')
}
let bundledExecutable

export const launchChromium = async ({ executablePath, timeoutMs = 20000 } = {}) => {
   let path = executablePath || process.env.CHROMIUM_PATH || process.env.CHROMIUM_EXECUTABLE_PATH
   const env = { ...process.env }
   if (!path) {
      const { default: bundled } = await import('@sparticuz/chromium')
      bundledExecutable ||= bundled.executablePath()
      path = await bundledExecutable
      if (process.platform === 'linux') {
         const linked = spawnSync('ldd', [path], { encoding: 'utf8' })
         if (/lib(?:nspr4|nss3|nssutil3|expat)\.so(?:\.\d+)?\s*=>\s*not found/.test(linked.stdout || '')) {
            const libraries = await bundledLibraryPath()
            env.LD_LIBRARY_PATH = [libraries, env.LD_LIBRARY_PATH].filter(Boolean).join(':')
         }
      }
   }
   return chromium.launch({ executablePath: path, headless: true, timeout: timeout(timeoutMs), env, args: ['--disable-dev-shm-usage', '--disable-background-networking'] })
}

export const scrapeWithChromium = async (input, { browser, allowPrivate = false, timeoutMs = 20000, waitForSelector, screenshot = false, viewport = { width: 1280, height: 720 } } = {}) => {
   const url = browserUrl(input, allowPrivate), limit = timeout(timeoutMs)
   const owned = !browser
   if (owned) browser = await launchChromium({ timeoutMs: limit })
   let context
   try {
      context = await browser.newContext({ viewport, serviceWorkers: 'block', acceptDownloads: false, ignoreHTTPSErrors: false })
      if (!allowPrivate) await context.route('**/*', async route => {
         const target = route.request().url()
         if (!/^https?:/i.test(target)) return /^(data|blob|about):/i.test(target) ? route.continue() : route.abort('blockedbyclient')
         try { browserUrl(target, false); return route.continue() }
         catch { return route.abort('blockedbyclient') }
      })
      const page = await context.newPage()
      page.setDefaultTimeout(limit)
      const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: limit })
      if (waitForSelector) await page.waitForSelector(waitForSelector, { timeout: limit })
      const data = await page.evaluate(() => {
         const link = element => element.href || ''
         const image = element => element.currentSrc || element.getAttribute('src') || element.getAttribute('data-src') || element.getAttribute('data-original') || ''
         const resolve = value => { try { return new URL(value, document.baseURI).href } catch { return '' } }
         const meta = selector => document.querySelector(selector)?.getAttribute('content') || ''
         return {
            title: document.title, description: meta('meta[name="description"]'), metaImage: resolve(meta('meta[property="og:image"]')),
            text: document.body?.innerText || '',
            links: [...document.querySelectorAll('a[href]')].slice(0, 500).map(element => ({ url: resolve(link(element)), text: (element.innerText || element.getAttribute('aria-label') || '').trim() })),
            images: [...document.querySelectorAll('img')].slice(0, 500).map(element => ({ url: resolve(image(element)), alt: element.getAttribute('alt') || '' }))
         }
      })
      const filter = (items, field) => {
         const seen = new Set(), output = []
         for (const item of items) {
            if (!/^https?:/i.test(item.url)) continue
            try { browserUrl(item.url, allowPrivate) } catch { continue }
            if (seen.has(item.url)) continue
            seen.add(item.url); output.push({ url: item.url, [field]: safeText(item[field], 250) })
            if (output.length === 100) break
         }
         return output
      }
      const output = { url: url.href, finalUrl: page.url(), status: response?.status() ?? null, title: safeText(data.title, 200), description: safeText(data.description, 500), text: safeText(data.text, 8000), links: filter(data.links, 'text'), images: filter(data.images, 'alt') }
      if (data.metaImage && /^https?:/i.test(data.metaImage)) {
         try { browserUrl(data.metaImage, allowPrivate); output.metaImage = data.metaImage } catch { /* private target omitted */ }
      }
      if (screenshot) output.screenshot = await page.screenshot({ type: 'png', fullPage: false, timeout: limit })
      return output
   } finally {
      if (context) await context.close().catch(() => {})
      if (owned) await browser.close().catch(() => {})
   }
}
