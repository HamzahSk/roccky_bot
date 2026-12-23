import test from 'node:test'
import assert from 'node:assert/strict'
import { parseVidSave, vidSave } from '../lib/scrapers/vidsave.js'

const youtubeUrl = 'https://youtu.be/tt9U3MjpTm0'
const media = {
   success: true,
   data: {
      id: 'tt9U3MjpTm0',
      title: 'Mock YouTube video',
      duration: 125,
      resources: [
         { quality: '1080P', format: 'mp4', type: 'video', resource_content: 'https://media.example/video-1080' },
         { quality: '720P', format: 'mp4', type: 'video', resource_content: 'https://media.example/video-720' },
         { quality: '256KBPS', format: 'mp3', type: 'audio', resource_content: 'https://media.example/audio-256' },
         { quality: '128KBPS', format: 'mp3', type: 'audio', resource_content: 'https://media.example/audio-128' }
      ]
   }
}

const response = value => new Response(JSON.stringify(value), {
   headers: { 'content-type': 'application/json' }
})

const makeFetch = (requests = []) => async (url, options = {}) => {
   const address = String(url)
   requests.push({ url: address, options })
   if (address.endsWith('/media/parse')) return response(media)
   if (address.endsWith('/media/download'))
      return response({ data: { download_url: 'https://media.example/ready-file' } })
   throw new Error(`Unexpected URL: ${address}`)
}

test('VidSave scraper returns all available video and audio qualities, ordered high to low', async () => {
   const parsed = await parseVidSave(youtubeUrl, { fetchImpl: makeFetch() })
   assert.deepEqual(parsed.available_qualities.video, ['1080P', '720P'])
   assert.deepEqual(parsed.available_qualities.audio, ['256KBPS', '128KBPS'])
   assert.equal(parsed.metadata.id, 'tt9U3MjpTm0')
})

test('VidSave requests the exact selected YouTube video quality', async () => {
   const requests = []
   const result = await vidSave(youtubeUrl, {
      type: 'video',
      quality: '720',
      fetchImpl: makeFetch(requests)
   })
   assert.equal(result.success, true)
   assert.equal(result.data.selected_resource.quality, '720P')
   assert.equal(result.data.download.download_url, 'https://media.example/ready-file')
   assert.equal(requests[1].options.body.get('request'), 'https://media.example/video-720')
})

test('VidSave requests the selected audio bitrate and accepts numeric aliases', async () => {
   const requests = []
   const result = await vidSave(youtubeUrl, {
      type: 'audio',
      quality: '128',
      fetchImpl: makeFetch(requests)
   })
   assert.equal(result.data.selected_resource.quality, '128KBPS')
   assert.equal(requests[1].options.body.get('request'), 'https://media.example/audio-128')
})

test('VidSave rejects non-YouTube URLs before making network requests', async () => {
   let called = false
   await assert.rejects(
      vidSave('https://example.org/video', { fetchImpl: async () => { called = true } }),
      /URL harus berasal dari YouTube/
   )
   assert.equal(called, false)
})
