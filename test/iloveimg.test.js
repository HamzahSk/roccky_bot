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
