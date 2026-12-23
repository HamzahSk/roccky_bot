import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { launchChromium, scrapeWithChromium } from './browser.mjs'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pS8AAAAASUVORK5CYII=', 'base64')

test('Chromium renders JavaScript, extracts links/images and captures a PNG', { timeout: 60000 }, async t => {
   const server = createServer((request, response) => {
      if (request.url === '/pixel.png') { response.writeHead(200, { 'content-type': 'image/png' }); response.end(png); return }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end('<!doctype html><title>Chromium fixture</title><h1>Local</h1><a href="/target">Target</a><img src="/pixel.png" alt="pixel"><script>setTimeout(() => { const p = document.createElement("p"); p.id = "ready"; p.textContent = "JS ready"; document.body.append(p) }, 30)</script>')
   })
   await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done) })
   t.after(() => new Promise(done => server.close(done)))
   const browser = await launchChromium()
   t.after(() => browser.close())
   const url = `http://127.0.0.1:${server.address().port}/`
   const result = await scrapeWithChromium(url, { browser, allowPrivate: true, waitForSelector: '#ready', screenshot: true })
   assert.equal(result.status, 200)
   assert.equal(result.title, 'Chromium fixture')
   assert.ok(result.text.includes('JS ready'))
   assert.ok(result.links.some(link => link.url === `${url}target` && link.text === 'Target'))
   assert.ok(result.images.some(image => image.url === `${url}pixel.png` && image.alt === 'pixel'))
   assert.equal(result.screenshot.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
})

test('Chromium rejects private targets unless explicitly allowed for local testing', async () => {
   await assert.rejects(scrapeWithChromium('http://127.0.0.1:1234/'), { code: 'CHROMIUM_BAD_INPUT' })
})
