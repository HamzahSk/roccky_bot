import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { sendDownloaderFile } from '../lib/functions/downloader.js'
import { capcut } from '../lib/scrapers/capcut.js'
import { douyin } from '../lib/scrapers/douyin.js'
import { facebook, parseFacebookPage } from '../lib/scrapers/facebook.js'
import { googleDrive } from '../lib/scrapers/google-drive.js'
import { instagram } from '../lib/scrapers/instagram.js'
import { mediafire } from '../lib/scrapers/mediafire.js'
import { pinterest } from '../lib/scrapers/pinterest.js'
import { reddit } from '../lib/scrapers/reddit.js'
import { twitter } from '../lib/scrapers/twitter.js'
import { videy } from '../lib/scrapers/videy.js'
import { y2mate } from '../lib/scrapers/y2mate.js'

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
const page = (data, head = '') => `<html><head>${head}</head><body><script type="application/json" data-sjs>${JSON.stringify(data)}</script></body></html>`
// routes: [[substring, response factory]]; anything else is an unexpected request.
const mock = routes => {
   const calls = []
   return { calls, fetchImpl: async (input, init) => {
      const url = String(input); calls.push({ url, headers: new Headers(init?.headers) })
      const route = routes.find(([part]) => url.includes(part))
      if (!route) throw new Error(`unexpected ${url}`)
      return route[1](url)
   } }
}
const down = status => () => new Response('refused', { status })

test('downloader scrapers are self-contained files', () => {
   const folder = new URL('../lib/scrapers/', import.meta.url)
   assert.ok(!readdirSync(folder).includes('downloader-utils.js'))
   for (const name of ['capcut', 'douyin', 'facebook', 'fdown', 'fdownloader', 'google-drive', 'instagram', 'mediafire', 'pinterest', 'real-y2mate', 'reddit', 'savetik', 'snaptik', 'savefrom', 'tiktok', 'twitter', 'videy', 'vidsave', 'y2mate', 'ytdownloaderhub']) {
      const imports = readFileSync(new URL(`${name}.js`, folder), 'utf8').split('\n').filter(line => line.startsWith('import '))
      const siblings = imports.filter(line => /['"]\.\//.test(line))
      assert.deepEqual(siblings, [], name)
   }
})

test('Facebook reads the matching video, its quality and its audio track from the page', async () => {
   const tag = name => Buffer.from(JSON.stringify({ vencode_tag: name })).toString('base64')
   const sd = 'https://video.xx.fbcdn.net/sd.mp4', hd = `https://video.xx.fbcdn.net/hd.mp4?efg=${encodeURIComponent(tag('dash_h264-basic-gen2_720p'))}`, m4a = 'https://video.xx.fbcdn.net/audio.mp4'
   const data = {
      next: { id: '222', browser_native_sd_url: 'https://video.xx.fbcdn.net/other.mp4' },
      video: { id: '111', browser_native_sd_url: sd, browser_native_hd_url: hd },
      detail: { id: '111', length_in_second: 12.5, owner: { name: 'Pemilik' }, preferred_thumbnail: { image: { uri: 'https://scontent.xx.fbcdn.net/t.jpg' } } },
      dash: { video_id: '111', representations: [{ mime_type: 'video/mp4', base_url: hd }, { mime_type: 'audio/mp4', base_url: m4a, bandwidth: 64000 }] }
   }
   const html = page(data, '<meta property="og:title" content="1.2K views · 30 reactions | Judul video">'), options = mock([['facebook.com/', () => new Response(html)]]), url = 'https://www.facebook.com/reel/111'
   const info = await facebook.info(url, options)
   assert.equal(info.title, 'Judul video'); assert.equal(info.uploader, 'Pemilik'); assert.equal(info.duration, 12.5)
   assert.deepEqual(info.options.map(item => item.formatId), ['video:720', 'video:360', 'audio:original'])
   assert.equal((await facebook.download(url, options)).media[0].url, hd)
   assert.equal((await facebook.download(url, { ...options, quality: '360p' })).media[0].url, sd)
   assert.deepEqual((await facebook.download(url, { ...options, type: 'audio' })).media[0], { type: 'audio', url: m4a, format: 'm4a', quality: 'original', formatId: 'audio:original' })
   await assert.rejects(facebook.download(url, { ...options, formatId: 'video:9999' }), { code: 'DOWNLOADER_BAD_FORMAT' })
   assert.equal(parseFacebookPage(html, '333'), null)
   const silent = mock([['facebook.com/', () => new Response(page({ ...data, dash: { video_id: '111', representations: [{ mime_type: 'video/mp4', base_url: hd }] } }))]])
   assert.equal((await facebook.info(url, silent)).options[0].hasAudio, false)
   await assert.rejects(facebook.download(url, { ...silent, type: 'audio' }), /tidak punya audio/)
   const saved = mock([]); assert.equal((await facebook.download(url, { ...saved, html })).media[0].url, hd); assert.equal(saved.calls.length, 0)
   await assert.rejects(facebook.info(url, mock([['facebook.com/', () => new Response('<title>Facebook</title>')]])), { code: 'DOWNLOADER_UNAVAILABLE' })
   await assert.rejects(facebook.info(url, mock([['facebook.com/', down(429)]])), { code: 'DOWNLOADER_BLOCKED' })
   await assert.rejects(facebook.info('https://facebook.com.evil.test/reel/111', saved), { code: 'DOWNLOADER_BAD_URL' })
})

test('Instagram keeps album order and falls back to the embed page', async () => {
   const image = 'https://scontent.cdninstagram.com/1.jpg', clip = 'https://scontent.cdninstagram.com/2.mp4', url = 'https://www.instagram.com/reel/ABCdef12345/?igsh=x'
   const album = { code: 'ABCdef12345', media_type: 8, caption: { text: 'Album' }, user: { username: 'akun' }, carousel_media: [{ display_uri: image }, { video_versions: [{ url: clip, width: 720, height: 1280 }] }] }
   const options = mock([['/reel/ABCdef12345/', () => new Response(page({ other: { code: 'lain', media_type: 1 }, album }))]])
   const data = await instagram.download(url, options)
   assert.deepEqual(data.media.map(item => [item.type, item.url]), [['image', image], ['video', clip]]); assert.equal(data.uploader, 'akun'); assert.equal(data.media[1].quality, '720p')
   assert.deepEqual((await instagram.download(url, { ...options, type: 'audio' })).media.map(item => item.url), [clip])
   const context = JSON.stringify({ gql_data: { shortcode_media: { is_video: true, video_url: clip, owner: { username: 'akun' }, display_url: image } } })
   const embed = mock([['/embed/captioned/', () => new Response(`<script>x({"contextJSON":${JSON.stringify(context)}})</script>`)], ['/reel/', down(429)]])
   assert.equal((await instagram.download(url, embed)).media[0].url, clip)
   await assert.rejects(instagram.info(url, mock([['instagram.com', down(429)]])), { code: 'DOWNLOADER_BLOCKED' })
   await assert.rejects(instagram.info('https://www.instagram.com/akun/', mock([])), { code: 'DOWNLOADER_UNAVAILABLE' })
})

test('X/Twitter picks MP4 qualities, handles GIFs and private posts, and falls back to vxtwitter', async () => {
   const at = size => `https://video.twimg.com/ext/${size}/a.mp4`, url = 'https://x.com/a/status/12345'
   const tweet = { text: 'Halo', author: { name: 'Akun' }, media: { all: [{ type: 'video', duration: 9, thumbnail_url: 'https://pbs.twimg.com/t.jpg', formats: [{ container: 'm3u8', url: 'https://video.twimg.com/a.m3u8' }, ...['480x270', '1280x720', '1920x1080'].map(size => ({ container: 'mp4', url: at(size) }))] }] } }
   const options = mock([['api.fxtwitter.com', () => json({ code: 200, tweet })]])
   assert.deepEqual((await twitter.info(url, options)).options.map(item => item.formatId), ['video:1080', 'video:720', 'video:270'])
   assert.equal((await twitter.download(url, options)).media[0].url, at('1280x720'))
   assert.equal((await twitter.download(url, { ...options, quality: 'highest' })).media[0].url, at('1920x1080'))
   assert.equal((await twitter.download(url, { ...options, type: 'audio' })).media[0].url, at('480x270'))
   const gif = mock([['api.fxtwitter.com', () => json({ code: 200, tweet: { media: { all: [{ type: 'gif', url: 'https://video.twimg.com/g.mp4' }] } } })]])
   await assert.rejects(twitter.download(url, { ...gif, type: 'audio' }), /tidak punya audio/)
   const spare = mock([['api.fxtwitter.com', down(503)], ['api.vxtwitter.com', () => json({ text: 'Halo', media_extended: [{ type: 'image', url: 'https://pbs.twimg.com/1.jpg' }] })]])
   assert.deepEqual((await twitter.download(url, spare)).media.map(item => item.type), ['image'])
   const secret = mock([['api.fxtwitter.com', () => json({ code: 401 }, 401)]])
   await assert.rejects(twitter.info(url, secret), { code: 'DOWNLOADER_PRIVATE' }); assert.equal(secret.calls.length, 1)
   await assert.rejects(twitter.info('https://x.com/a', mock([])), { code: 'DOWNLOADER_BAD_URL' })
})

test('Pinterest reads videos and original images from the pin API, then the pin page', async () => {
   const url = 'https://id.pinterest.com/pin/123456789/', image = { orig: { url: 'https://i.pinimg.com/originals/a.png', width: 900 }, '236x': { url: 'https://i.pinimg.com/236x/a.png', width: 236 } }
   const api = pin => mock([['PinResource/get', () => json({ resource_response: { data: pin } })]])
   const clip = 'https://v1.pinimg.com/videos/iht/720p/a.mp4', data = await pinterest.download(url, api({ title: 'Pin', images: image, videos: { video_list: { V_HLS: { url: 'https://v1.pinimg.com/a.m3u8' }, V_720P: { url: clip, duration: 5000 } } } }))
   assert.equal(data.media[0].url, clip); assert.equal(data.media[0].quality, '720p')
   assert.deepEqual((await pinterest.download(url, api({ images: image }))).media, [{ type: 'image', url: image.orig.url, format: 'png' }])
   const fallback = mock([['PinResource/get', down(403)], ['/pin/123456789/', () => new Response(page({ initialReduxState: { pins: { 123456789: { images: image } } } }))]])
   assert.equal((await pinterest.download(url, fallback)).media[0].url, image.orig.url)
   await assert.rejects(pinterest.info(url, mock([['pinterest.com', down(403)]])), { code: 'DOWNLOADER_BLOCKED' })
})

test('Reddit reads MP4 files, galleries and images from the embed page', async () => {
   const url = 'https://www.reddit.com/r/test/comments/abc123/judul/', attr = value => JSON.stringify(value).replaceAll('"', '&quot;')
   const post = (body, extra = {}) => mock([['embed.reddit.com', () => new Response(`<h1>Judul</h1><a data-faceplate-tracking-context="${attr({ post: { id: 't3_abc123', ...extra } })}"></a>${body}`)]])
   const at = height => ({ source: { url: `https://packaged-media.redd.it/${height}.mp4`, dimensions: { width: height, height: height * 2 } } })
   const clip = post(`<shreddit-player packaged-media-json="${attr({ playbackMp4s: { duration: 8, permutations: [at(360), at(720)] } })}"></shreddit-player>`)
   const data = await reddit.download(url, clip); assert.equal(data.title, 'Judul'); assert.equal(data.duration, 8); assert.equal(data.media[0].quality, '720p')
   const gallery = post('<gallery-carousel><img src="https://preview.redd.it/judul-v0-aaa.png?width=640"><img src="https://preview.redd.it/judul-v0-aaa.png?width=320"><img src="https://preview.redd.it/bbb.jpg?width=640"></gallery-carousel>')
   assert.deepEqual((await reddit.download(url, gallery)).media.map(item => item.url), ['https://i.redd.it/aaa.png', 'https://i.redd.it/bbb.jpg'])
   assert.equal((await reddit.download(url, post('', { url: 'https://i.redd.it/one.jpeg' }))).media[0].url, 'https://i.redd.it/one.jpeg')
   await assert.rejects(reddit.download(url, post('<shreddit-player src="https://v.redd.it/a.m3u8"></shreddit-player>')), /MP4 siap unduh/)
   await assert.rejects(reddit.info(url, mock([['reddit.com', down(403)]])), { code: 'DOWNLOADER_BLOCKED' })
})

test('Y2Mate follows the site token, redirect and progress flow', async t => {
   let progress = 0
   const { calls, fetchImpl } = mock([
      ['y2-mate.sc/', () => new Response("<script>var token='tok,1';</script>")],
      ['/api/v1/init', () => json({ error: '0', convertURL: 'https://a.example.test/convert?sig=1' })],
      ['a.example.test/convert', () => json({ error: 0, redirect: 1, redirectURL: 'https://b.example.test/convert?sig=2&v=old' })],
      ['b.example.test/convert', () => json({ error: 0, progressURL: 'https://b.example.test/progress?id=1', downloadURL: 'https://b.example.test/download?sig=3' })],
      ['b.example.test/progress', () => json({ error: 0, progress: progress += 3, title: 'Judul' })]
   ])
   t.mock.method(globalThis, 'fetch', fetchImpl)
   const data = await y2mate('https://youtu.be/jNQXAC9IVRw', { format: 'mp4', pollIntervalMs: 0 }), download = new URL(data.downloadUrl)
   assert.equal(data.title, 'Judul'); assert.deepEqual(['v', 'f', 'r'].map(key => download.searchParams.get(key)), ['jNQXAC9IVRw', 'mp4', 'y2-mate.sc'])
   assert.equal(calls[1].headers.get('x-init-token'), 'tok,1'); assert.equal(new URL(calls[3].url).searchParams.get('v'), 'jNQXAC9IVRw')
   await assert.rejects(y2mate('https://example.com/watch?v=jNQXAC9IVRw'), TypeError)
})

test('MediaFire and Google Drive resolve the original file name, size and link', async () => {
   const link = 'https://download1.mediafire.com/x/abc/Nama+File.zip', url = 'https://www.mediafire.com/file/abc/Nama_File.zip/file'
   for (const attributes of [`href="${link}"`, `href="#" data-scrambled-url="${Buffer.from(link).toString('base64')}"`]) {
      const file = await mediafire(url, mock([['mediafire.com', () => new Response(`<a id="downloadButton" ${attributes}>Download (1.5MB)</a>`)]]))
      assert.deepEqual([file.name, file.size, file.downloadUrl], ['Nama File.zip', 1572864, link])
   }
   await assert.rejects(mediafire(url, mock([['mediafire.com', () => new Response('<title>File not found</title>')]])), { code: 'DOWNLOADER_UNAVAILABLE' })
   await assert.rejects(mediafire('https://www.mediafire.com/folder/abc/x', mock([])), /Folder/)

   const id = '1l_5RK28JRL19wpT22B', drive = `https://drive.google.com/file/d/${id}/view?usp=sharing`
   const small = await googleDrive(drive, mock([[`id=${id}`, () => new Response('halo', { headers: { 'content-type': 'text/plain', 'content-length': '4', 'content-disposition': `attachment; filename="a.txt"; filename*=UTF-8''halo%20dunia.txt` } })]]))
   assert.deepEqual([small.name, small.size, small.mimetype], ['halo dunia.txt', 4, 'text/plain'])
   const form = `<span class="uc-name-size"><a href="#">besar.npz</a> (476M)</span><form id="download-form" action="https://drive.usercontent.google.com/download"><input type="submit"><input type="hidden" name="id" value="${id}"><input type="hidden" name="confirm" value="t"><input type="hidden" name="uuid" value="u-1"></form>`
   const large = await googleDrive(`https://drive.google.com/open?id=${id}`, mock([['usercontent', () => new Response(form, { headers: { 'content-type': 'text/html' } })]]))
   assert.equal(large.name, 'besar.npz'); assert.equal(large.size, 476 * 1024 ** 2); assert.equal(new URL(large.downloadUrl).searchParams.get('uuid'), 'u-1')
   await assert.rejects(googleDrive(drive, mock([['usercontent', () => new Response(null, { status: 302, headers: { location: 'https://accounts.google.com/signin' } })]])), { code: 'DOWNLOADER_PRIVATE' })
   await assert.rejects(googleDrive(drive, mock([['usercontent', down(404)]])), /tidak ditemukan/)
   await assert.rejects(googleDrive('https://drive.google.com/drive/folders/abcdefghijk', mock([])), /Folder/)

   const replies = [], sent = [], m = { chat: 'a', reply: async value => { replies.push(value) } }, sock = { sendMedia: async (...args) => { sent.push(args) } }
   await sendDownloaderFile(m, sock, large); assert.equal(sent.length, 0); assert.match(replies[0], /melebihi batas[^]*uuid=u-1/)
   await sendDownloaderFile(m, sock, small); assert.equal(sent[0][4].fileName, 'halo dunia.txt')
})

test('CapCut, Douyin and Videy read their public pages', async () => {
   const template = data => `<script type="application/json" id="__MODERN_ROUTER_DATA__">${JSON.stringify({ loaderData: { layout: null, $: { templateDetail: data } } })}</script>`
   const cc = 'https://www.capcut.com/t/abc/', clip = 'https://v16-capcut.capcutcdn-us.com/a/?x=1&y=2'
   const data = await capcut(cc, mock([['capcut.com', () => new Response(template({ templateId: '71', title: 'Templat', videoUrl: clip, templateDuration: 17563, author: { name: 'Akun' } }))]]))
   assert.deepEqual([data.title, data.downloadUrl, data.duration], ['Templat', clip, 17.563])
   await assert.rejects(capcut(cc, mock([['capcut.com', () => new Response(template({ templateId: '', videoUrl: clip }))]])), { code: 'DOWNLOADER_UNAVAILABLE' })

   const share = item => () => new Response(`<script>window._ROUTER_DATA = ${JSON.stringify({ loaderData: { layout: null, 'video_(id)/page': { videoInfoRes: { item_list: item ? [item] : [] } } } })}</script>`)
   const video = 'https://aweme.snssdk.com/aweme/v1/playwm/?video_id=1', short = 'https://v.douyin.com/abc/'
   const { calls, fetchImpl } = mock([['v.douyin.com', () => new Response(null, { status: 302, headers: { location: 'https://www.iesdouyin.com/share/video/7246960984374512957/?region=ID' } })], ['iesdouyin.com', share({ desc: 'Judul', author: { nickname: 'Akun' }, video: { duration: 19782, play_addr: { url_list: [video] } } })]])
   assert.deepEqual((await douyin(short, { fetchImpl })).media, [{ type: 'video', url: video }]); assert.equal(calls.at(-1).url, 'https://www.iesdouyin.com/share/video/7246960984374512957/')
   const photos = await douyin('https://www.douyin.com/note/7246960984374512957', mock([['/share/note/', share({ images: [{ url_list: ['https://p3.douyinpic.com/1.jpg'] }, { url_list: ['https://p3.douyinpic.com/2.jpg'] }], video: { play_addr: { url_list: [video] } } })]]))
   assert.deepEqual(photos.media.map(item => item.type), ['image', 'image'])
   await assert.rejects(douyin('https://www.douyin.com/video/7246960984374512957', mock([['iesdouyin.com', share(null)]])), { code: 'DOWNLOADER_UNAVAILABLE' })

   const file = type => () => new Response('x', { headers: { 'content-type': type, 'content-length': '1' } })
   assert.equal((await videy('https://videy.co/v?id=7ZH1ZRIF', mock([['7ZH1ZRIF.mp4', file('video/mp4')]]))).downloadUrl, 'https://cdn.videy.co/7ZH1ZRIF.mp4')
   assert.equal((await videy('https://videy.co/v?id=7ZH1ZRIF2', mock([['.mp4', down(404)], ['.mov', file('video/quicktime')]]))).downloadUrl, 'https://cdn.videy.co/7ZH1ZRIF2.mov')
   await assert.rejects(videy('https://videy.co/v?id=7ZH1ZRIF', mock([['videy.co', down(404)]])), /tidak ditemukan/)
   await assert.rejects(videy('https://videy.co/', mock([])), { code: 'DOWNLOADER_BAD_URL' })
})
