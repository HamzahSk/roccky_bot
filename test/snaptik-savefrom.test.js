import test from 'node:test'
import assert from 'node:assert/strict'
import '../config.js'
import { parseSnapTikResponse } from '../lib/scrapers/snaptik.js'
import { parseSavefromResponse, chooseSavefromOption, savefromDetect } from '../lib/scrapers/savefrom.js'
import { resolveTikTok, resolveYouTubeDownload } from '../lib/scrapers/downloader.js'
import { sendAlbumMedia, sendDownloaderMedia } from '../lib/functions/downloader.js'

const unavailable = async () => { const error = new Error('unavailable'); error.name = 'DownloaderError'; error.code = 'DOWNLOADER_BLOCKED'; throw error }

test('SnapTik parser maps video, slideshow album, and rejects unsafe media', () => {
   const video = parseSnapTikResponse({
      title: 'Video', cover: 'https://cdn.example.test/cover.jpg', duration: 12,
      download_link: {
         no_watermark_hd: 'https://cdn.example.test/hd.mp4',
         no_watermark: 'https://cdn.example.test/play.mp4',
         watermark: 'https://cdn.example.test/wm.mp4',
         mp3: 'https://cdn.example.test/music.mp3'
      }
   })
   assert.equal(video.hdplay, 'https://cdn.example.test/hd.mp4')
   assert.equal(video.play, 'https://cdn.example.test/play.mp4')
   assert.equal(video.music, 'https://cdn.example.test/music.mp3')
   assert.equal(video.images, undefined)

   const album = parseSnapTikResponse({
      title: 'Album',
      photos: [
         'https://cdn.example.test/1.jpg',
         'https://cdn.example.test/1.jpg',
         'http://cdn.example.test/insecure.jpg',
         'https://127.0.0.1/private.jpg',
         'https://cdn.example.test/2.jpg'
      ],
      download_link: { mp3: 'https://cdn.example.test/music.mp3', zip: 'https://cdn.example.test/photos.zip' }
   })
   assert.deepEqual(album.images, ['https://cdn.example.test/1.jpg', 'https://cdn.example.test/2.jpg'])
   assert.equal(album.play, undefined)

   assert.throws(() => parseSnapTikResponse({ error: 'private video secret-body' }),
      error => error.code === 'DOWNLOADER_PRIVATE' && !error.message.includes('secret-body'))
})

test('SaveFrom parser keeps only downloadable MP4/MP3 and picks requested quality', () => {
   const parsed = parseSavefromResponse({
      meta: { title: 'Lagu', duration: '3:20' },
      url: [
         { ext: 'mp4', quality: '720p', url: 'https://cdn.example.test/720.mp4', downloadable: true },
         { ext: 'mp4', quality: '1080p', url: 'https://cdn.example.test/1080.mp4', downloadable: true },
         { ext: 'mp3', quality: '320kbps', url: 'https://cdn.example.test/320.mp3', downloadable: true },
         { ext: 'webm', quality: '720p', url: 'https://cdn.example.test/720.webm', downloadable: true },
         { ext: 'mp4', quality: '360p', url: 'http://cdn.example.test/360.mp4', downloadable: true }
      ]
   })
   assert.equal(parsed.title, 'Lagu')
   assert.equal(parsed.duration, 200)
   assert.equal(chooseSavefromOption(parsed.options, { type: 'video', format: 'mp4', quality: '720p' }).url, 'https://cdn.example.test/720.mp4')
   assert.equal(chooseSavefromOption(parsed.options, { type: 'audio', format: 'mp3' }).quality, '320kbps')
   assert.equal(savefromDetect('https://youtu.be/jNQXAC9IVRw'), 'youtube')
   assert.equal(savefromDetect('https://www.tiktok.com/@a/video/1'), null)
})

test('TikTok fallback chain reaches SnapTik and YouTube chain reaches SaveFrom last', async () => {
   const tt = 'https://vt.tiktok.com/example'
   const album = await resolveTikTok(tt, {
      providers: {
         tiktok: unavailable,
         tiktokFallback: unavailable,
         snaptik: async () => ({ title: 'Album', images: ['https://cdn.example.test/1.jpg', 'https://cdn.example.test/2.jpg'], music: 'https://cdn.example.test/a.mp3' })
      }
   })
   assert.equal(album.source, 'snaptik')
   assert.equal(album.images.length, 2)
   await assert.rejects(resolveTikTok(tt, {
      providers: { tiktok: unavailable, tiktokFallback: unavailable, snaptik: unavailable }
   }), { code: 'DOWNLOADER_BLOCKED' })

   const calls = []
   const providers = {
      real: { resolve: unavailable },
      vidsave: unavailable,
      legacy: unavailable,
      hub: { download: unavailable },
      savefrom: async (url, options) => { calls.push([url, options.type, options.format]); return { downloadUrl: 'https://cdn.example.test/savefrom.mp4', title: 'SaveFrom', format: 'mp4', quality: '720p' } }
   }
   const result = await resolveYouTubeDownload('https://youtu.be/jNQXAC9IVRw', { type: 'video', providers })
   assert.equal(result.provider, 'savefrom')
   assert.deepEqual(calls, [['https://www.youtube.com/watch?v=jNQXAC9IVRw', 'video', 'mp4']])
})

test('album media sends one album, splits past 30, and falls back per image', async () => {
   const m = { chat: '123@g.us' }
   const sent = []
   const sock = { sendMessage: async (chat, content) => { sent.push(content); return { key: { id: String(sent.length) } } } }
   const items = Array.from({ length: 35 }, (_, index) => ({ type: 'image', source: `/tmp/${index}.jpg` }))
   await sendAlbumMedia(m, sock, items, { caption: 'Album TikTok', sendOne: async () => { throw new Error('must not send one by one') } })
   assert.equal(sent.length, 2)
   assert.equal(sent[0].album.length, 30)
   assert.equal(sent[0].album[0].caption, 'Album TikTok')
   assert.equal(sent[1].album.length, 5)
   assert.equal(sent[1].album[0].caption, '31-35/35')

   const singles = []
   const failing = { sendMessage: async () => { throw new Error('album rejected') } }
   await sendAlbumMedia(m, failing, items.slice(0, 3), {
      caption: 'Album TikTok', numbered: true,
      sendOne: async (item, index, caption) => { singles.push([item.source, index, caption]) }
   })
   assert.deepEqual(singles.map(([, , caption]) => caption), ['Album TikTok', '2/3', '3/3'])

   const mediaSent = []
   await sendDownloaderMedia(m, { sendMessage: async (chat, content) => { mediaSent.push(content) } }, {}, {
      title: 'Slideshow',
      media: [
         { type: 'image', url: 'https://cdn.example.test/1.jpg' },
         { type: 'image', url: 'https://cdn.example.test/2.jpg' }
      ]
   }, { all: true })
   assert.equal(mediaSent.length, 1)
   assert.equal(mediaSent[0].album.length, 2)
   assert.equal(mediaSent[0].album[0].caption, 'Slideshow')
})
