import test from 'node:test'
import assert from 'node:assert/strict'
import { iloveimgUpscale, normalizeMultiplier, parsePageConfig } from '../lib/scrapers/iloveimg.js'

const samplePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pS8AAAAASUVORK5CYII=', 'base64')

const page = `
   <script>
      var ilovepdfConfig = {"token":"test-token","servers":["api3g"],"upscaleimage":{"mb":6,"files":1,"pxsize":33177600}};
      ilovepdfConfig.taskId = 'task-123';
   </script>
`

test('iLoveIMG scraper follows upload, process, and result download flow', async () => {
   const requests = []
   const fetchImpl = async (url, options = {}) => {
      const address = String(url)
      requests.push({ url: address, options })
      if (address === 'https://www.iloveimg.com/id/tingkatkan-gambar')
         return new Response(page, { headers: { 'content-type': 'text/html' } })
      if (address === 'https://api3g.iloveimg.com/v1/upload')
         return new Response(JSON.stringify({ server_filename: 'input.png' }), { headers: { 'content-type': 'application/json' } })
      if (address === 'https://api3g.iloveimg.com/v1/process')
         return new Response(JSON.stringify({ status: 'TaskSuccess', download_filename: 'output.png' }), { headers: { 'content-type': 'application/json' } })
      if (address === 'https://api3g.iloveimg.com/v1/download/task-123')
         return new Response(samplePng, { headers: { 'content-type': 'image/png' } })
      throw new Error(`Unexpected URL: ${address}`)
   }

   const result = await iloveimgUpscale(samplePng, { multiplier: 4, fetchImpl })
   assert.equal(result.success, true)
   assert.equal(result.result.multiplier, 4)
   assert.deepEqual(result.result.files[0].data, samplePng)
   assert.equal(requests.length, 4)
   assert.equal(requests[1].options.body.get('task'), 'task-123')
   assert.equal(requests[2].options.body.get('tool'), 'upscaleimage')
   assert.equal(requests[2].options.body.get('multiplier'), '4')
   assert.equal(requests[2].options.body.get('files[0][server_filename]'), 'input.png')
})

test('iLoveIMG scraper parses its page config and accepts supported scale aliases', () => {
   assert.equal(parsePageConfig(page).taskId, 'task-123')
   assert.equal(normalizeMultiplier('2x'), 2)
   assert.equal(normalizeMultiplier('hd'), 4)
   assert.throws(() => normalizeMultiplier(3), /Multiplier tidak didukung/)
})

const flowFetch = (requests, { source, download } = {}) => async (url, options = {}) => {
   const address = String(url)
   requests.push(address)
   if (address === 'https://www.iloveimg.com/id/tingkatkan-gambar')
      return new Response(page, { headers: { 'content-type': 'text/html' } })
   if (source && address === source.url) return source.response()
   if (address === 'https://api3g.iloveimg.com/v1/upload')
      return new Response(JSON.stringify({ server_filename: 'input.png' }), { headers: { 'content-type': 'application/json' } })
   if (address === 'https://api3g.iloveimg.com/v1/process')
      return new Response(JSON.stringify({ status: 'TaskSuccess', download_filename: 'output.png' }), { headers: { 'content-type': 'application/json' } })
   if (address === 'https://api3g.iloveimg.com/v1/download/task-123')
      return download ? download() : new Response(samplePng, { headers: { 'content-type': 'image/png' } })
   throw new Error(`Unexpected URL: ${address}`)
}

test('iLoveIMG source URL must be public and is capped while streaming', async () => {
   const privateRequests = []
   await assert.rejects(
      iloveimgUpscale('http://127.0.0.1/private.png', { fetchImpl: flowFetch(privateRequests) }),
      { code: 'ILOVEIMG_INPUT_FETCH_FAILED' }
   )
   assert.ok(!privateRequests.some(address => address.includes('127.0.0.1')))

   const requests = []
   const source = { url: 'https://cdn.example.test/big.png', response: () => new Response(Buffer.alloc(4096), { headers: { 'content-type': 'image/png' } }) }
   await assert.rejects(
      iloveimgUpscale(source.url, { maxInputBytes: 1024, fetchImpl: flowFetch(requests, { source }) }),
      { code: 'ILOVEIMG_TOO_LARGE' }
   )
   assert.ok(!requests.some(address => address.endsWith('/v1/upload')))
})

test('iLoveIMG result download is capped instead of buffered without limit', async () => {
   const requests = []
   const download = () => new Response(Buffer.alloc(4096), { headers: { 'content-type': 'image/png', 'content-length': '4096' } })
   await assert.rejects(
      iloveimgUpscale(samplePng, { maxDownloadBytes: 1024, fetchImpl: flowFetch(requests, { download }) }),
      { code: 'ILOVEIMG_TOO_LARGE' }
   )
})
