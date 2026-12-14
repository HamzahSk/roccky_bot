import test from 'node:test'
import assert from 'node:assert/strict'
import { upscaleImage } from '../lib/scrapers/iloveimg.js'

const samplePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pS8AAAAASUVORK5CYII=', 'base64')

test('iLoveIMG scraper uploads an image and returns the selected upscale result', async () => {
   const originalFetch = globalThis.fetch
   const requests = []
   globalThis.fetch = async (url, options = {}) => {
      requests.push({ url: String(url), options })
      if (String(url) === 'https://www.iloveimg.com/upscale-image')
         return new Response(`var ilovepdfConfig = {"token":"test-token","servers":["api3g"]}; ilovepdfConfig.taskId = 'task-123';`, { headers: { 'content-type': 'text/html' } })
      if (String(url) === 'https://api3g.iloveimg.com/v1/upload')
         return new Response(JSON.stringify({ server_filename: 'input.png' }), { headers: { 'content-type': 'application/json' } })
      if (String(url) === 'https://api3g.iloveimg.com/v1/upscale')
         return new Response(samplePng, { headers: { 'content-type': 'image/png' } })
      throw new Error(`Unexpected URL: ${url}`)
   }

   try {
      const result = await upscaleImage(samplePng, 4)
      assert.equal(result.scale, 4)
      assert.equal(result.mime, 'image/png')
      assert.deepEqual(result.buffer, samplePng)
      assert.equal(requests.length, 3)
      assert.equal(requests[2].options.body.get('scale'), '4')
      assert.equal(requests[2].options.body.get('server_filename'), 'input.png')
   } finally {
      globalThis.fetch = originalFetch
   }
})

test('iLoveIMG scraper rejects unsupported scale before making a request', async () => {
   await assert.rejects(upscaleImage(samplePng, 3), /2x atau 4x/)
})
