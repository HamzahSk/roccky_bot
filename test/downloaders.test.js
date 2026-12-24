import '../config.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { realY2mate, realY2mateAllowedFeatures, realY2mateAppPolicy, realY2mateCheckBlocked, realY2mateFormats, realY2matePlaylist, realY2matePricing, realY2mateResolve, realY2mateSearch, realY2mateVideoInfo, realY2mateVpnStatus } from '../lib/scrapers/real-y2mate.js'
import { ytDownloaderHub, ytDownloaderHubCancel, ytDownloaderHubDownload, ytDownloaderHubFileUrl, ytDownloaderHubHealth, ytDownloaderHubInfo, ytDownloaderHubJob, ytDownloaderHubSelectFormat, ytDownloaderHubStart } from '../lib/scrapers/ytdownloaderhub.js'
import { DownloaderError, downloaderFilename, downloaderSelection, downloaderUrl, downloaderUrls, getSocialDownloadInfo, getYouTubeInfo, getYouTubeQualities, resolveSocialDownload, resolveTikTok, resolveYouTubeDownload, searchYouTube, youtubeDownloaderId, youtubeDownloaderItemUrl, youtubeDownloaderPlaylistId } from '../lib/scrapers/downloader.js'
import youtubePlugins, { parseYouTubeCutArguments, parseYouTubeDownloadArguments, parseYouTubeMultiArguments, parseYouTubePlaylistArguments } from '../plugins/download/youtube-audio.js'
import socialPlugins, { parseSocialDownloadArguments } from '../plugins/download/social.js'
import facebookPlugin, { parseFacebookArguments } from '../plugins/download/facebook.js'
import { fdown, parseFdownResult } from '../lib/scrapers/fdown.js'
import { fDownloader, fDownloaderSanitizeSource, parseFDownloaderResult } from '../lib/scrapers/fdownloader.js'
import instagramPlugin from '../plugins/download/instagram.js'
import twitterPlugin from '../plugins/download/twitter.js'
import pinterestPlugin from '../plugins/download/pin.js'
import autoDownloadPlugin from '../plugins/download/_auto-download.js'
import { sendDownloaderMedia } from '../lib/functions/downloader.js'

const id = 'jNQXAC9IVRw', second = 'dQw4w9WgXcQ', jobId = '0123456789abcdef0123456789abcdef'
const video = `https://www.youtube.com/watch?v=${id}`
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
const unavailable = () => { throw new DownloaderError('DOWNLOADER_BLOCKED', 'Provider paused') }
const message = (extra = {}) => { const replies = [], reactions = []; return { chat: 'test@g.us', sender: 'sender@s.whatsapp.net', replies, reactions, async reply(value) { replies.push(value) }, async react(value) { reactions.push(value) }, ...extra } }
const socket = () => { const media = [], messages = []; return { media, messages, async sendMedia(...args) { media.push(args) }, async sendMessage(...args) { messages.push(args) } } }
const hubOption = (formatId, kind, ext, qualityHeight, hasAudio = true) => ({ format_id: formatId, kind, ext, quality_height: qualityHeight, has_audio: hasAudio, quality_label: qualityHeight ? `${qualityHeight}p` : null })
const mockHub = (overrides = {}) => ({ info: async () => ({ platform: 'facebook', title: 'Hub video', duration: 20, options: [{ formatId: 'video:720', kind: 'video', ext: 'mp4', qualityHeight: 720, hasAudio: true }] }), download: async () => ({ downloadUrl: 'https://cdn.example.test/hub.mp4', filename: 'hub.mp4' }), ...overrides })
const mockReal = (overrides = {}) => ({ resolve: async () => ({ downloadUrl: 'https://cdn.example.test/real.mp4', title: 'Real', duration: 19, format: 'mp4', type: 'video' }), ...overrides })

 test('downloader URL and selection helpers reject private, credentialed and spoofed hosts', () => {
   for (const value of [id, `http://youtu.be/${id}`, `https://www.youtube.com/watch?v=${id}`, `https://m.youtube.com/shorts/${id}`, `https://www.youtube.com/embed/${id}`, `https://youtube.com/live/${id}`]) assert.equal(youtubeDownloaderId(value), id)
   assert.equal(youtubeDownloaderId(`https://youtube.com.evil.test/watch?v=${id}`), null)
   assert.equal(youtubeDownloaderId(`https://youtube.com:8443/watch?v=${id}`), null)
   assert.equal(youtubeDownloaderPlaylistId('PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf'), 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf')
   assert.equal(youtubeDownloaderPlaylistId(`http://www.youtube.com/playlist?list=PLabc123`), 'PLabc123')
   assert.equal(youtubeDownloaderItemUrl({ type: 'stream', id }), video)
   assert.equal(youtubeDownloaderItemUrl({ type: 'stream', url: 'https://evil.test/a', id }), video)
   assert.equal(youtubeDownloaderItemUrl({ type: 'stream', id: `/watch?v=${id}` }), video)
   assert.equal(youtubeDownloaderItemUrl({ type: 'stream', id: 'https://evil.test/a' }), null)
   assert.equal(youtubeDownloaderItemUrl({ type: 'playlist', id: 'PLabc123' }), 'https://www.youtube.com/playlist?list=PLabc123')
   assert.equal(downloaderUrl('http://example.test/a', undefined, { httpsOnly: false }), 'http://example.test/a')
   assert.throws(() => downloaderUrl('http://example.test/a'), { code: 'DOWNLOADER_BAD_URL' })
   for (const value of ['https://127.0.0.1/a', 'https://user:pass@example.com/a', 'https://[::1]/a', 'file:///etc/passwd', {}]) assert.throws(() => downloaderUrl(value, 'https://example.test'), { code: 'DOWNLOADER_BAD_URL' })
   assert.deepEqual(downloaderSelection('1,3-4'), [1, 3, 4])
   assert.throws(() => downloaderSelection('1-4'), { code: 'DOWNLOADER_BAD_INPUT' })
   assert.equal(downloaderFilename('a/b:video', 'mp4'), 'a_b_video.mp4')
   assert.deepEqual(downloaderUrls(`Lihat ${video}, dan https://x.com/a/status/1!`), [video, 'https://x.com/a/status/1'])
})

 test('real-y2mate exposes its catalog and public search, playlist and metadata contract', async () => {
   assert.deepEqual(realY2mateFormats().audio[0], { format: 'mp3', bitrates: ['320kbps', '192kbps', '128kbps', '64kbps'] })
   assert.deepEqual(realY2mateFormats().video.map(item => item.format), ['mp4', 'webm', 'mkv'])
   assert.equal(realY2mate.tools()[0].id, 'youtube')
   assert.equal(realY2mate.detect(video), 'youtube')
   assert.equal(realY2mate.detect('https://facebook.com/a'), null)
   const calls = []
   const fetchImpl = async (url, options) => {
      const address = new URL(url); calls.push({ address, options })
      if (address.hostname === 'yt-meta.convert1s.com' && address.pathname === '/search') return json({ items: [{ type: 'stream', id: video, title: 'Video', thumbnailUrl: 'https://i.ytimg.com/a.jpg', duration: 19, viewCount: 42 }, { type: 'channel', id: 'UCabcdef', title: 'Channel' }, { type: 'playlist', id: 'PLabc123', title: 'Playlist' }], nextPageToken: 'next', hasNextPage: true })
      if (address.pathname === '/playlist') return json({ playlist: { title: 'List' }, items: [{ id, title: 'One' }, { id, title: 'Duplicate' }, { id: second, title: 'Two' }] })
      if (address.pathname === '/oembed') return json({ title: 'Me at the zoo', author_name: 'jawed', thumbnail_url: 'https://i.ytimg.com/a.jpg' })
      if (address.pathname === '/allowed-features') return json({ allowed_features: ['download_multi', 'download_playlist'], country: 'ID' })
      if (address.pathname === '/vpn-status') return json({ blocked: 0, country: 'ID' })
      if (address.pathname === '/api/pricing') return json({ country: 'ID', tier: 'free', plans: { monthly: { price: 5 } } })
      if (address.pathname === '/api/app-policy') return json({ appRequired: false, code: 'OK' })
      if (address.pathname === '/api/check') return json({ blocked: true, message: 'DMCA' })
      throw new Error(`Unexpected ${address.href}`)
   }
   const search = await realY2mateSearch('lofi', { limit: 3, pageToken: 'token', fetchImpl })
   assert.equal(search.total, 3); assert.equal(search.videos.length, 1); assert.equal(search.channels.length, 1); assert.equal(search.playlists.length, 1); assert.equal(search.nextPageToken, 'next')
   assert.equal(calls[0].address.searchParams.get('q'), 'lofi'); assert.equal(calls[0].address.searchParams.get('limit'), '3'); assert.equal(calls[0].address.searchParams.get('page'), 'token')
   const playlist = await realY2matePlaylist('https://www.youtube.com/playlist?list=PLabc123', { fetchImpl })
   assert.equal(playlist.title, 'List'); assert.deepEqual(playlist.items.map(item => item.id), [id, second])
   assert.equal((await realY2mateVideoInfo(id, { fetchImpl })).title, 'Me at the zoo')
   assert.deepEqual((await realY2mateAllowedFeatures({ fetchImpl })).allowedFeatures, ['download_multi', 'download_playlist'])
   assert.equal((await realY2mateVpnStatus({ fetchImpl })).blocked, false)
   assert.equal((await realY2matePricing({ fetchImpl })).plans[0].price, 5)
   assert.equal((await realY2mateAppPolicy(video, { fetchImpl })).appRequired, false)
   assert.equal((await realY2mateCheckBlocked(video, { fetchImpl })).blocked, true)
   assert.equal(calls[0].options.headers.get('origin'), 'https://real-y2mate.com')
})

 test('real-y2mate uses hub v3, polls status and honors app policy and format validation', async () => {
   const calls = []
   const fetchImpl = async (url, options) => {
      const address = new URL(url); calls.push({ address, options })
      if (address.pathname === '/api/app-policy') return json({ appRequired: false })
      if (address.pathname === '/api/download') return json({ statusUrl: 'https://worker.example.test/status/one', title: 'Title' })
      if (address.pathname === '/status/one') return json({ download_url: 'https://worker.example.test/files/one/output.mp4?token=short', filename: 'one.mp4', duration: 19, status: 'completed', qualityChanged: true, selectedQuality: '360p' })
      throw new Error(`Unexpected ${address.href}`)
   }
   const data = await realY2mateResolve(`https://youtu.be/${id}`, { type: 'video', format: 'mp4', quality: '720p', pollIntervalMs: 1, fetchImpl })
   assert.equal(data.downloadUrl, 'https://worker.example.test/files/one/output.mp4?token=short'); assert.equal(data.duration, 19); assert.equal(data.qualityChanged, true); assert.equal(data.provider, 'real-y2mate')
   assert.deepEqual(JSON.parse(calls[1].options.body), { url: video, os: 'windows', output: { type: 'video', format: 'mp4', quality: '720p' } })
   assert.equal(calls[2].address.hostname, 'worker.example.test')
   const audio = await realY2mateResolve(video, { type: 'audio', format: 'mp3', bitrate: '192kbps', fetchImpl: async (url, options) => { if (new URL(url).pathname === '/api/app-policy') return json({ appRequired: false }); assert.deepEqual(JSON.parse(options.body).audio, { bitrate: '192k' }); return json({ downloadUrl: 'https://cdn.example.test/a.mp3', title: 'Audio' }) } })
   assert.equal(audio.format, 'mp3')
   await assert.rejects(realY2mateResolve(video, { type: 'video', format: 'avi', fetchImpl }), { code: 'DOWNLOADER_BAD_FORMAT' })
   await assert.rejects(realY2mateResolve(video, { type: 'audio', format: 'wav', bitrate: '320k', fetchImpl }), { code: 'DOWNLOADER_BAD_FORMAT' })
   await assert.rejects(realY2mateResolve(video, { fetchImpl: async () => json({ appRequired: true, code: 'APP_REQUIRED' }) }), error => error.code === 'DOWNLOADER_BLOCKED' && error.message.includes('APP_REQUIRED'))
})

 test('YTDownloaderHub exposes platforms, normalizes info and selects safe formats', async () => {
   assert.deepEqual(ytDownloaderHub.tools().map(item => item.platform), ['youtube', 'youtube-shorts', 'tiktok', 'facebook', 'instagram', 'twitter', 'pinterest', 'reddit'])
   assert.equal(ytDownloaderHub.limits().maxFileMb, 500); assert.equal(ytDownloaderHub.limits().playlist, false); assert.equal(ytDownloaderHub.limits().tiktokStatus, 'not-live')
   for (const [value, platform] of [['https://www.facebook.com/reel/1', 'facebook'], ['https://fb.watch/1', 'facebook'], ['https://www.instagram.com/reel/1', 'instagram'], ['https://x.com/a/status/1', 'twitter'], ['https://pin.it/a', 'pinterest'], ['https://www.pinterest.co.uk/pin/1', 'pinterest'], ['https://www.reddit.com/r/test/comments/1', 'reddit'], ['https://vt.tiktok.com/a', 'tiktok'], [`https://youtu.be/${id}`, 'youtube']]) assert.equal(ytDownloaderHub.detect(value), platform)
   assert.equal(ytDownloaderHub.detect('https://facebook.com.evil.test/a'), null); assert.equal(ytDownloaderHub.detect('https://facebook.com:8443/a'), null)
   const calls = []
   const fetchImpl = async (url, options) => { calls.push({ url: String(url), options }); return json({ platform: 'instagram', title: 'Reel', uploader: 'NASA', duration: 30, thumbnail: 'https://cdn.example.test/a.jpg', options: [hubOption('video:1080', 'video', 'mp4', 1080), hubOption('video:720', 'video+audio', 'mp4', 720), hubOption('video:360', 'video', 'mp4', 360), hubOption('audio:mp3', 'audio-only', 'mp3'), hubOption('audio:m4a', 'audio', 'm4a'), { ...hubOption('video:large', 'video', 'mp4', 2160), size_over_limit: true }] }) }
   const data = await ytDownloaderHubInfo('http://www.instagram.com/reel/1', { fetchImpl })
   assert.equal(data.title, 'Reel'); assert.equal(data.options.length, 6); assert.equal(calls[0].url, 'https://ytdownloaderhub.com/api/info'); assert.deepEqual(JSON.parse(calls[0].options.body), { url: 'https://www.instagram.com/reel/1' })
   assert.equal(ytDownloaderHubSelectFormat(data.options, { type: 'video', format: 'mp4' }).formatId, 'video:720'); assert.equal(ytDownloaderHubSelectFormat(data.options, { type: 'audio', format: 'mp3' }).formatId, 'audio:mp3')
   assert.equal(ytDownloaderHubSelectFormat([114, 40, null].map(filesizeMb => ({ formatId: `video:${filesizeMb}`, kind: 'video', ext: 'mp4', qualityHeight: 720, hasAudio: true, filesizeMb })), { type: 'video', quality: '720p' }).formatId, 'video:40')
   assert.equal(ytDownloaderHubSelectFormat(data.options, { type: 'video', format: 'mp4', quality: '480p' }).formatId, 'video:360')
   assert.equal(ytDownloaderHubSelectFormat(data.options, { type: 'audio', format: 'm4a' }).formatId, 'audio:m4a')
   assert.equal(ytDownloaderHubSelectFormat(data.options, { formatId: 'video:large' }), null)
})

 test('YTDownloaderHub starts, polls, cancels and resolves relative job files without calling TikTok', async () => {
   const calls = []
   const fetchImpl = async (url, options) => {
      const address = new URL(url); calls.push({ address, options })
      if (address.pathname === '/health') return json({ ok: true })
      if (address.pathname === '/api/download') return json({ job: { id: jobId, status: 'queued' } })
      if (address.pathname === `/api/jobs/${jobId}` && options.method === 'DELETE') return json({ job: { id: jobId, status: 'cancelled' } })
      if (address.pathname === `/api/jobs/${jobId}`) return json({ job: { id: jobId, status: 'completed', download_url: `/api/files/${jobId}`, filename: 'video.mp4', filesize: 42 } })
      throw new Error(`Unexpected ${address.href}`)
   }
   assert.equal((await ytDownloaderHubHealth({ fetchImpl })).ok, true)
   const started = await ytDownloaderHubStart('https://www.facebook.com/reel/1', 'video:720', { fetchImpl }); assert.equal(started.status, 'queued')
   assert.equal((await ytDownloaderHubJob(jobId, { fetchImpl })).filesize, 42)
   const result = await ytDownloaderHubDownload('https://www.facebook.com/reel/1', 'video:720', { fetchImpl, pollIntervalMs: 1 })
   assert.equal(result.downloadUrl, `https://ytdownloaderhub.com/api/files/${jobId}`); assert.equal(result.filename, 'video.mp4')
   assert.equal((await ytDownloaderHubCancel(jobId, { fetchImpl })).status, 'cancelled')
   assert.equal(ytDownloaderHubFileUrl(jobId), `https://ytdownloaderhub.com/api/files/${jobId}`)
   await assert.rejects(ytDownloaderHubDownload('https://vt.tiktok.com/a', 'video:mp4', { fetchImpl: () => { throw new Error('must not call') } }), { code: 'DOWNLOADER_BLOCKED' })
   await assert.rejects(ytDownloaderHubInfo('https://www.reddit.com/r/a', { fetchImpl: async () => json({ ok: false, error: 'Private video' }, 422) }), error => error.code === 'DOWNLOADER_BLOCKED' && error.status === 422)
})

 test('YouTube fallback chain prefers real-y2mate, then VidSave, Y2Mate and Hub', async () => {
   const calls = []
   const real = mockReal({ resolve: async (url, options) => { calls.push(['real', url, options.type]); return { downloadUrl: 'https://cdn.example.test/real.mp4', title: 'Real' } } })
   const providers = { real, vidsave: async (url, options) => { calls.push(['vidsave', url, options.type, options.quality]); throw new Error('VidSave unavailable') }, legacy: async (_url, options) => { calls.push(['y2mate', options.format]); return { downloadUrl: 'https://cdn.example.test/legacy.mp3' } }, hub: mockHub({ download: async () => { calls.push(['hub']); return { downloadUrl: 'https://cdn.example.test/hub.mp4' } } }) }
   assert.equal((await resolveYouTubeDownload(video, { type: 'video', providers })).provider, 'real-y2mate'); assert.deepEqual(calls, [['real', video, 'video']])
   calls.length = 0
   assert.equal((await resolveYouTubeDownload(video, { type: 'audio', providers: { ...providers, real: { resolve: unavailable } } })).provider, 'y2mate'); assert.deepEqual(calls, [['vidsave', video, 'audio', 'auto'], ['y2mate', 'mp3']])
   calls.length = 0
   assert.equal((await resolveYouTubeDownload(video, { type: 'video', providers: { ...providers, real: { resolve: unavailable } } })).provider, 'y2mate'); assert.deepEqual(calls, [['vidsave', video, 'video', 'auto'], ['y2mate', 'mp4']])
   calls.length = 0
   assert.equal((await resolveYouTubeDownload(video, { type: 'video', quality: '360p', providers: { ...providers, real: { resolve: unavailable } } })).provider, 'ytdownloaderhub'); assert.deepEqual(calls, [['vidsave', video, 'video', '360p'], ['hub']])
   assert.equal((await resolveYouTubeDownload(video, { type: 'video', quality: '720p', providers: { ...providers, real: { resolve: unavailable } } })).provider, 'y2mate')
   calls.length = 0
   assert.equal((await resolveYouTubeDownload(video, { type: 'video', providers: { real: { resolve: unavailable }, vidsave: unavailable, legacy: unavailable, hub: providers.hub } })).provider, 'ytdownloaderhub'); assert.deepEqual(calls, [['hub']])
   calls.length = 0
   const vidsave = async (url, options) => { calls.push(['vidsave', url, options.type, options.quality]); return { data: { metadata: { title: 'VidSave', duration: 20 }, selected_resource: { format: 'mp3', quality: '256KBPS' }, download: { download_url: 'https://cdn.example.test/vidsave.mp3' }, available_qualities: ['256KBPS', '128KBPS'] } } }
   const fallback = await resolveYouTubeDownload(video, { type: 'audio', bitrate: '256kbps', providers: { ...providers, real: { resolve: unavailable }, vidsave } })
   assert.equal(fallback.provider, 'vidsave'); assert.equal(fallback.quality, '256KBPS'); assert.deepEqual(fallback.availableQualities, ['256KBPS', '128KBPS']); assert.deepEqual(calls, [['vidsave', video, 'audio', '256']])
   await assert.rejects(resolveYouTubeDownload(video, { type: 'video', format: 'avi', providers }), { code: 'DOWNLOADER_BAD_FORMAT' })
})

 test('search and metadata preserve yt-search fallback and real result types', async () => {
   const real = { search: async () => ({ items: [{ type: 'stream', id, url: video, title: 'Real', duration: 19 }], videos: [{ id }], nextPageToken: 'next', hasNextPage: true }), videoInfo: async () => ({ title: 'Metadata' }) }
   assert.equal((await searchYouTube('query', { providers: { real } })).videos[0].timestamp, '0:19')
   const fallback = await searchYouTube('query', { providers: { real: { search: unavailable }, searchFallback: async () => ({ all: [{ type: 'video', videoId: id, url: video, title: 'Fallback', duration: { seconds: 19, timestamp: '0:19' }, views: 5, author: { name: 'A' } }] }) } })
   assert.equal(fallback.source, 'yt-search'); assert.equal(fallback.videos[0].seconds, 19); assert.equal(fallback.videos[0].uploader, 'A')
   assert.equal((await getYouTubeInfo(id, { providers: { real } })).title, 'Metadata')
   assert.equal((await getYouTubeInfo(id, { providers: { real: { videoInfo: unavailable }, hub: { info: async () => ({ title: 'Hub', uploader: 'Uploader', options: [] }) } } })).source, 'ytdownloaderhub')
   assert.equal((await getSocialDownloadInfo(video, { providers: { hub: { info: unavailable }, real: { videoInfo: async () => ({ title: 'Real', authorName: 'Uploader' }) } } })).source, 'real-y2mate')
})

 test('social downloads read the platform first and fall back to other sites only when it fails', async () => {
   const hub = mockHub(), noHub = { info: () => { throw new Error('must not call') } }, down = { info: unavailable, download: unavailable }
   const found = source => ({ info: async () => ({ source, options: [] }), download: async () => ({ source, media: [{ type: 'video', url: 'https://cdn.example.test/a.mp4', quality: '720p' }] }) })
   const links = { instagram: 'https://www.instagram.com/reel/1', pinterest: 'https://pin.it/1', twitter: 'https://x.com/a/status/1', reddit: 'https://www.reddit.com/r/test/comments/1' }
   for (const [platform, url] of Object.entries(links)) {
      assert.equal((await resolveSocialDownload(url, { providers: { hub: noHub, [platform]: found(platform) } })).source, platform)
      assert.equal((await getSocialDownloadInfo(url, { providers: { hub: noHub, [platform]: found(platform) } })).source, platform)
      assert.equal((await resolveSocialDownload(url, { providers: { hub, [platform]: down } })).source, 'ytdownloaderhub')
      assert.equal((await getSocialDownloadInfo(url, { providers: { hub, [platform]: down } })).title, 'Hub video')
   }
   const secret = { download: async () => { throw new DownloaderError('DOWNLOADER_PRIVATE', 'Akun privat') } }
   await assert.rejects(resolveSocialDownload(links.twitter, { providers: { hub: noHub, twitter: secret } }), /Akun privat/)
   const facebook = 'https://www.facebook.com/reel/1', run = (providers, options) => resolveSocialDownload(facebook, { ...options, providers: { hub: noHub, facebook: down, fdownloader: down, fdown: down, ...providers } })
   assert.equal((await run({ facebook: found('facebook') })).source, 'facebook')
   assert.equal((await run({ fdownloader: found('fdownloader') })).source, 'fdownloader')
   assert.equal((await run({ fdown: found('fdown') })).source, 'fdown')
   await assert.rejects(run(), error => error.code === 'DOWNLOADER_BLOCKED' && error.message.split('Cadangan').length === 3)
   // The page tops out at 720p, so a higher request asks the other sites and otherwise keeps the page result.
   assert.equal((await run({ facebook: found('facebook'), fdownloader: found('fdownloader') }, { quality: '1080p' })).source, 'fdownloader')
   assert.equal((await run({ facebook: found('facebook') }, { quality: 'highest' })).source, 'facebook')
   const tiktok = { title: 'TikTok', duration: 12, music: 'https://cdn.example.test/a.mp3', play: 'https://cdn.example.test/a.mp4' }, tt = 'https://vt.tiktok.com/a'
   assert.equal((await resolveSocialDownload(tt, { providers: { hub: noHub, tiktok: async () => tiktok } })).source, 'tikwm')
   assert.equal((await getSocialDownloadInfo(tt, { providers: { tiktok: async () => tiktok } })).source, 'tikwm')
   const spare = { tiktok: unavailable, tiktokFallback: async () => ({ title: 'Cadangan', photos: [{ downloadUrl: 'https://cdn.example.test/1.jpg' }, { downloadUrl: 'https://cdn.example.test/2.jpg' }] }) }
   assert.deepEqual((await resolveSocialDownload(tt, { providers: spare })).media.map(item => item.type), ['image', 'image'])
   await assert.rejects(resolveTikTok(tt, { providers: { tiktok: unavailable, tiktokFallback: unavailable, snaptik: unavailable } }), { code: 'DOWNLOADER_BLOCKED' })
})

test('Facebook, Instagram, X/Twitter, Pinterest and Reddit commands use the shared fallback routes', async () => {
   const calls = [], sent = [], sock = socket()
   const Scrap = { resolveSocialDownload: async (url, options) => { calls.push({ url, options }); return { platform: ytDownloaderHub.detect(url), title: 'Test', media: [{ type: 'video', url: 'https://cdn.example.test/a.mp4' }] } } }
   const Func = { sendDownloaderMedia: async (m, socket, functions, data, options) => { sent.push({ platform: data.platform, options }) } }
   const cases = [
      [facebookPlugin, 'facebook', 'https://www.facebook.com/reel/1', 'video'],
      [facebookPlugin, 'fbmp3', 'https://fb.watch/1', 'audio'],
      [facebookPlugin, 'fbvn', 'https://www.facebook.com/reel/1', 'audio'],
      [instagramPlugin, 'ig', 'https://www.instagram.com/reel/1'],
      [twitterPlugin, 'tw', 'https://x.com/a/status/1'],
      [pinterestPlugin, 'pin', 'https://www.pinterest.com/pin/1'],
      [socialPlugins.find(plugin => plugin.command === 'reddit'), 'reddit', 'https://www.reddit.com/r/test/comments/1', 'video']
   ]
   for (const [plugin, command, url, type] of cases) {
      const m = message({ quoted: { body: url, text: 'invalid parsed text' } })
      await plugin.run(m, { sock, Func, Scrap, isPrefix: '.', command, args: command === 'ig' ? [] : [url], text: url })
      assert.equal(calls.at(-1).url, url)
      if (type) assert.equal(calls.at(-1).options?.type, type)
      assert.equal(plugin.category, 'download')
   }
   assert.equal(sent[1].options.audio, true); assert.equal(sent[2].options.ptt, true)
   assert.equal(sent[3].options.all, true); assert.equal(sent[4].options.all, true); assert.equal(sent[5].options.all, true); assert.equal(sent[6].options.all, true)
   const wrong = message(), before = calls.length
   await facebookPlugin.run(wrong, { sock, Func, Scrap, isPrefix: '.', command: 'facebook', args: ['https://x.com/a/status/1'] })
   assert.equal(calls.length, before); assert.match(wrong.replies[0], /Invalid URL/)
})

test('auto-download routes social platforms and YouTube through the shared fallback chain', async () => {
   const calls = [], sent = [], sock = socket()
   const Scrap = { resolveSocialDownload: async url => { calls.push(['social', url]); return { platform: ytDownloaderHub.detect(url), media: [{ type: 'video', url: 'https://cdn.example.test/a.mp4' }] } }, resolveYouTubeDownload: async (url, options) => { calls.push(['youtube', url, options.type]); return { downloadUrl: 'https://cdn.example.test/a.mp4', title: 'YouTube', duration: 20 } } }
   const Func = { sendDownloaderMedia: async (m, socket, functions, data, options) => { sent.push({ platform: data.platform, options }) } }
   for (const url of ['https://www.facebook.com/reel/1', 'https://www.instagram.com/reel/1', 'https://x.com/a/status/1', 'https://pin.it/1', 'https://www.reddit.com/r/test/comments/1', 'https://vt.tiktok.com/a']) {
      const m = message()
      await autoDownloadPlugin.run(m, { sock, Func, Scrap, body: url, user: { limit: 10 }, setting: { autoDownload: true, prefixes: ['.'] }, isPartner: true, isPremium: true })
      assert.equal(calls.at(-1)[0], 'social')
   }
   assert.equal(sent[3].options.all, true); assert.equal(sent[4].platform, 'reddit'); assert.equal(sent[5].platform, 'tiktok')
   await autoDownloadPlugin.run(message(), { sock, Func, Scrap, body: video, user: { limit: 10 }, setting: { autoDownload: true, prefixes: ['.'] }, isPartner: true, isPremium: true })
   assert.deepEqual(calls.at(-1), ['youtube', video, 'video'])
})

 test('social audio selects M4A when MP3 is absent and preserves gallery albums', async () => {
   const hub = mockHub({ info: async () => ({ platform: 'instagram', title: 'Reel', options: [{ formatId: 'audio:m4a', kind: 'audio', ext: 'm4a' }] }), download: async () => ({ downloadUrl: 'https://cdn.example.test/a.m4a', filename: 'a.m4a' }) })
   const data = await resolveSocialDownload('https://www.instagram.com/reel/1', { type: 'audio', providers: { hub } })
   assert.equal(data.media[0].format, 'm4a'); assert.equal(data.media[0].type, 'audio')
   const m = message(), sock = socket()
   await sendDownloaderMedia(m, sock, {}, { media: [{ type: 'image', url: 'https://cdn.example.test/a.jpg' }, { type: 'image', url: 'https://cdn.example.test/b.jpg' }, { type: 'image', url: 'https://cdn.example.test/c.jpg' }, { type: 'image', url: 'https://cdn.example.test/d.jpg' }, { type: 'audio', url: 'https://cdn.example.test/a.mp3' }] }, { all: true })
   assert.equal(sock.messages[0][1].album.length, 4)
   await sendDownloaderMedia(m, sock, {}, { media: [{ type: 'video', url: 'https://cdn.example.test/a.mp4' }, { type: 'audio', url: 'https://cdn.example.test/a.mp3' }] }, { audio: true })
   assert.equal(sock.media[0][1], 'https://cdn.example.test/a.mp3'); assert.equal(sock.media[0][4].audio, true)
})

 test('YouTube commands share one plugin file and all new commands use download category', async () => {
   const download = youtubePlugins.find(plugin => Array.isArray(plugin.command) && plugin.command.includes('ytmp3'))
   assert.deepEqual(download.command, ['ytmp3', 'ytmp4']); assert.ok(download.hidden.includes('yta')); assert.ok(download.hidden.includes('ytaudio'))
   assert.equal(download.category, 'download'); assert.ok(youtubePlugins.every(plugin => plugin.category === 'download')); assert.ok(socialPlugins.every(plugin => plugin.category === 'download')); assert.ok(download.hidden.includes('ytdl'))
   assert.equal(parseYouTubeDownloadArguments(`${video} 720p`, 'video').quality, '720p')
   assert.equal(parseYouTubeDownloadArguments(`${video} auto`, 'video').quality, 'auto')
   assert.equal(parseYouTubeDownloadArguments(`${video} highest`, 'video').quality, 'highest')
   assert.equal(parseYouTubeDownloadArguments(`${video} list`, 'video').quality, 'list')
   assert.equal(parseYouTubeDownloadArguments(`${video} 256`, 'audio').bitrate, '256')
   assert.equal(parseYouTubeDownloadArguments(`${video} --quality highest`, 'audio').bitrate, 'highest')
   assert.equal(parseYouTubeDownloadArguments(`${video} 192kbps`, 'audio').bitrate, '192kbps')
   assert.equal(parseYouTubeDownloadArguments(`${video} --format=wav`, 'audio').format, 'wav')
   assert.deepEqual(parseYouTubePlaylistArguments('PLabc123 --send 1,3-4').send, [1, 3, 4]); assert.equal(parseYouTubePlaylistArguments('PLabc123 --send 1').type, 'audio')
   assert.equal(parseYouTubeMultiArguments(`${video} https://youtu.be/${second} --audio`).urls.length, 2)
   assert.equal(parseYouTubeMultiArguments(`${video} ${id}`).urls.length, 1)
   assert.deepEqual(parseYouTubeCutArguments(`${video} 00:10 00:25`), { input: video, start: 10, end: 25, duration: 15 })
   assert.throws(() => parseYouTubeCutArguments(`${video} 00:10 01:20`), { code: 'DOWNLOADER_BAD_INPUT' })
   assert.equal(parseSocialDownloadArguments('https://x.com/a/status/1 --audio --format=m4a').format, 'm4a')
   const m = message(), sock = socket(), calls = []
   await download.run(m, { sock, command: 'ytmp4', text: video, isPrefix: '.', Scrap: { resolveYouTubeDownload: async (input, options) => { calls.push([input, options.type, options.quality]); return { downloadUrl: 'https://cdn.example.test/a.mp4', title: 'Video', type: 'video', format: 'mp4' } } } })
   assert.deepEqual(calls, [[video, 'video', '720p']]); assert.equal(sock.media[0][4].type, 'video')
   const quoted = message({ quoted: { body: video, text: 'ttps://www.youtube.com/watch?v=jNQXAC9IVRw' } })
   await download.run(quoted, { sock, command: 'yta', isPrefix: '.', Scrap: { resolveYouTubeDownload: async (input, options) => { assert.equal(input, video); assert.equal(options.type, 'audio'); return { downloadUrl: 'https://cdn.example.test/a.mp3', type: 'audio', format: 'mp3' } } } })
   assert.equal(sock.media[1][4].audio, true)
   const listing = message()
   await download.run(listing, { sock, command: 'ytdl', text: `${video} list`, isPrefix: '.', Scrap: { getYouTubeQualities: async (input, options) => { assert.equal(input, video); assert.equal(options.type, 'video'); return { qualities: ['1080P', '720P'] } }, resolveYouTubeDownload: () => { throw new Error('Listing must not trigger a download') } } })
   assert.match(listing.replies[0], /1080P/); assert.match(listing.replies[0], /720P/)
})

 test('YouTube quality listing uses VidSave and can fall back to Hub without downloading', async () => {
   const calls = []
   const vidsaveParse = async (url, options) => { calls.push(['vidsave', url, options.timeoutMs]); return { available_qualities: { video: ['1080P', '720P'], audio: ['256KBPS'] } } }
   const result = await getYouTubeQualities(video, { type: 'video', providers: { vidsaveParse } })
   assert.deepEqual(result, { type: 'video', qualities: ['1080P', '720P'], source: 'vidsave' }); assert.deepEqual(calls, [['vidsave', video, 15000]])
   const audio = await getYouTubeQualities(video, { type: 'audio', providers: { vidsaveParse } })
   assert.deepEqual(audio.qualities, ['256KBPS'])
   const hub = { info: async () => ({ options: [{ kind: 'video', quality: '720p' }, { kind: 'video', quality: '720p' }, { kind: 'audio', quality: '128kbps' }] }) }
   assert.deepEqual((await getYouTubeQualities(video, { type: 'video', providers: { vidsaveParse: unavailable, hub } })).qualities, ['720p'])
})

 test('ytcut creates an accurate local MP4 clip and removes temporary files', async t => {
   const directory = await mkdtemp(join(tmpdir(), 'roccky-downloader-cut-'))
   t.after(() => rm(directory, { recursive: true, force: true }))
   const input = join(directory, 'source.mp4'), output = join(directory, 'clip.mp4')
   const generated = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10:d=3', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', input], { encoding: 'utf8' })
   assert.equal(generated.status, 0, generated.error?.message || generated.stderr)
   const m = message(), sent = []
   const sock = { async sendMedia(chat, source, caption, quoted, options) { const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', source], { encoding: 'utf8' }); assert.equal(probe.status, 0, probe.stderr); sent.push({ duration: Number(JSON.parse(probe.stdout).format.duration), options }) } }
   const Func = { persistToFile: async () => input, probeMedia: async () => ({ format: { duration: 3 } }), ffmpeg: async (source, inputArgs, outputArgs) => { const result = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...inputArgs, '-i', source, ...outputArgs, output], { encoding: 'utf8' }); assert.equal(result.status, 0, result.error?.message || result.stderr); return output } }
   const cut = youtubePlugins.find(plugin => plugin.command === 'ytcut')
   await cut.run(m, { sock, Func, isPrefix: '.', text: `${video} 00:01 00:02`, Scrap: { resolveYouTubeDownload: async () => ({ downloadUrl: 'https://cdn.example.test/source.mp4', title: 'Source' }) } })
   assert.equal(m.replies.length, 0); assert.equal(sent.length, 1); assert.ok(sent[0].duration >= 0.9 && sent[0].duration <= 1.1); assert.equal(sent[0].options.type, 'video')
})

const fdPage = '<script>var k_url_search="https://v3.fdownloader.net/api/ajaxSearch",k_exp="111",k_token="page-token",k_url_convert="https://s1.convert.example/api/json/convert",k_prefix_name="FDownloader.net"</script>'
const fdHtml = `<div class="thumbnail"><div class="image-fb"><img src="https://cdn.example.test/t.jpg?a=1&amp;b=2"></div></div>
<div class="content"><div class="clearfix"><h3>Video uji</h3><p>1:05</p></div></div>
<input type="hidden" id="audioUrl" value="https://cdn.example.test/audio.mp4?x=1&amp;y=2"><input type="hidden" id="audioType" value="audio/mp4"><input type="hidden" id="FbId" value="987">
<table class="table"><thead><tr><th>Quality</th><th>Render</th><th></th></tr></thead><tbody>
<tr><td class="video-quality">1080p</td><td>Yes</td><td><button onclick="convertFile(this,'mp4')" data-videourl="https://cdn.example.test/1080.mp4" data-videotype="video/mp4" data-videocodec="avc1" data-fquality="1080p">Render</button></td></tr>
<tr><td class="video-quality">720p (HD)</td><td>No</td><td><a href="https://dl.example.test/hd?token=1" class="download-link-fb" title="Download 720p (HD)">Download</a></td></tr>
<tr><td class="video-quality">360p (SD)</td><td>No</td><td><a href="https://dl.example.test/sd?token=1" class="download-link-fb" title="Download 360p (SD)">Download</a></td></tr></tbody></table>
<table class="table"><tbody>${[128, 192, 256, 320].map(rate => `<tr><td class="video-quality">${rate}kbps</td><td>Yes</td><td><button onclick="convertFile(this,'mp3')" data-fquality="${rate}">Convert</button></td></tr>`).join('')}</tbody></table>
<script>k_url_convert = "https://s3.convert.example/api/json/convert"; k_exp = "222"; c_token = "convert-token"; var k_live = false;</script>`
const fdFetch = ({ html = fdHtml, search, verify, convert } = {}) => {
   const calls = []
   const fetchImpl = async (input, init) => {
      const url = new URL(input), body = Object.fromEntries(new URLSearchParams(init.body))
      if (url.hostname.endsWith('facebook.com')) return new Response('<title>Facebook</title>')
      calls.push({ url: url.href, body })
      if (url.pathname.startsWith('/en')) return new Response(fdPage)
      if (url.pathname === '/api/userverify') return verify ? verify() : json({ success: true, token: 'verify-token' })
      if (url.pathname === '/api/ajaxSearch') return search ? search() : json({ status: 'ok', data: html })
      if (url.pathname === '/api/json/convert') return convert ? convert(body) : json({ status: 'success', statusCode: 200, result: `https://dl.example.test/${body.ftype}-${body.fquality}`, fileSize: '3 MB' })
      throw new Error(`unexpected ${url}`)
   }
   return { calls, fetchImpl }
}
const fbUrl = 'https://www.facebook.com/share/v/1CEcqKVKnv/'

test('FDownloader parses MP4, render and MP3 rows and follows the site token flow', async () => {
   const parsed = parseFDownloaderResult(fdHtml)
   assert.deepEqual(parsed.formats.map(item => item.formatId), ['video:1080:render', 'video:720', 'video:360', 'audio:128', 'audio:192', 'audio:256', 'audio:320', 'audio:original'])
   assert.equal(parsed.title, 'Video uji'); assert.equal(parsed.duration, 65); assert.equal(parsed.id, '987'); assert.equal(parsed.live, false)
   assert.equal(parsed.thumbnail, 'https://cdn.example.test/t.jpg?a=1&b=2'); assert.equal(parsed.audio.url, 'https://cdn.example.test/audio.mp4?x=1&y=2')
   const { calls, fetchImpl } = fdFetch(), info = await getSocialDownloadInfo(fbUrl, { fetchImpl })
   assert.equal(info.source, 'fdownloader'); assert.equal(info.options.length, 8); assert.ok(info.options.every(item => !('url' in item) && !('convert' in item)))
   assert.deepEqual(calls.map(call => new URL(call.url).pathname), ['/en', '/api/userverify', '/api/ajaxSearch'])
   assert.deepEqual(calls[2].body, { k_exp: '111', k_token: 'page-token', q: fbUrl, html: '', lang: 'en', web: 'fdownloader.net', v: 'v2', w: '', cftoken: 'verify-token' })
})

test('FDownloader selects direct, rendered, MP3 and original audio formats', async () => {
   const { calls, fetchImpl } = fdFetch(), run = options => resolveSocialDownload(fbUrl, { fetchImpl, ...options })
   assert.equal((await run()).media[0].url, 'https://dl.example.test/hd?token=1')
   assert.equal((await run({ quality: '480p' })).media[0].quality, '360p (SD)')
   const render = await run({ quality: 'highest' })
   assert.equal(render.media[0].url, 'https://dl.example.test/mp4-1080p')
   assert.deepEqual(calls.at(-1), { url: 'https://s3.convert.example/api/json/convert', body: { ftype: 'mp4', v_id: '987', videoUrl: 'https://cdn.example.test/1080.mp4', videoType: 'video/mp4', videoCodec: 'avc1', audioUrl: 'https://cdn.example.test/audio.mp4?x=1&y=2', audioType: 'audio/mp4', fquality: '1080p', fname: 'FDownloader.net', exp: '222', token: 'convert-token', cv: 'v2' } })
   assert.equal((await run({ type: 'audio', bitrate: '320' })).media[0].url, 'https://dl.example.test/mp3-320')
   assert.ok(!('videoUrl' in calls.at(-1).body))
   assert.deepEqual((await run({ type: 'audio', format: 'm4a' })).media[0], { type: 'audio', url: 'https://cdn.example.test/audio.mp4?x=1&y=2', format: 'm4a', quality: 'original', formatId: 'audio:original' })
   assert.equal((await run({ formatId: 'video:360' })).media[0].url, 'https://dl.example.test/sd?token=1')
   await assert.rejects(run({ formatId: 'video:9999' }), { code: 'DOWNLOADER_BAD_FORMAT' })
   await assert.rejects(run({ type: 'audio', format: 'flac' }), { code: 'DOWNLOADER_BAD_FORMAT' })
   const failing = fdFetch({ convert: () => json({ status: 'success', statusCode: 500 }) })
   assert.equal((await resolveSocialDownload(fbUrl, { ...failing, quality: 'highest' })).media[0].quality, '720p (HD)')
   const silent = fdFetch({ html: fdHtml.replace(/<input[^>]*id="audioUrl"[^>]*>/, '') })
   assert.deepEqual((await resolveSocialDownload(fbUrl, { ...silent, type: 'audio' })).media.map(item => [item.type, item.quality]), [['video', '360p (SD)']])
})

test('FDownloader waits for queued conversions over WebSocket and bounds the wait', async () => {
   const opened = []
   const fake = events => class {
      constructor(url) { opened.push(url); this.handlers = {}; queueMicrotask(() => { for (const event of events) this.handlers.message?.(Buffer.from(event)) }) }
      on(name, handler) { this.handlers[name] = handler }
      terminate() { this.handlers.close?.() }
   }
   const queuedJob = () => json({ status: 'success', statusCode: 300, jobId: 'job/1' }), run = (events, extra) => fDownloader.download(fbUrl, { ...fdFetch({ convert: queuedJob }), formatId: 'video:1080:render', WebSocketImpl: fake(events), ...extra })
   const data = await run(['not json', JSON.stringify({ action: 'progress', value: 40 }), JSON.stringify({ action: 'success', url: 'https://dl.example.test/done.mp4' })])
   assert.equal(data.media[0].url, 'https://dl.example.test/done.mp4'); assert.equal(opened[0], 'wss://s3.convert.example/sub/job%2F1?fname=FDownloader.net')
   await assert.rejects(run([JSON.stringify({ action: 'error' })]), { code: 'DOWNLOADER_UNAVAILABLE' })
   await assert.rejects(run([], { convertTimeoutMs: 5 }), { code: 'DOWNLOADER_TIMEOUT' })
   await assert.rejects(run([JSON.stringify({ action: 'success', url: 'http://127.0.0.1/a' })]), { code: 'DOWNLOADER_UNAVAILABLE' })
})

test('FDownloader reports Cloudflare, private, live and invalid links', async () => {
   const challenge = () => new Response('<title>Just a moment...</title>', { status: 403 })
   await assert.rejects(resolveSocialDownload(fbUrl, { fetchImpl: async () => challenge() }), error => error.code === 'DOWNLOADER_BLOCKED' && /Cloudflare/.test(error.message))
   await assert.rejects(resolveSocialDownload(fbUrl, fdFetch({ search: challenge })), { code: 'DOWNLOADER_BLOCKED' })
   await assert.rejects(resolveSocialDownload(fbUrl, fdFetch({ search: () => json({ status: 'ok', mess: '<b>This video is private</b>' }) })), { code: 'DOWNLOADER_PRIVATE' })
   await assert.rejects(resolveSocialDownload(fbUrl, fdFetch({ search: () => json({ status: 'ok', data: '<p>k</p><script>k_live = true</script>' }) })), /Livestream/)
   const optional = fdFetch({ verify: () => new Response('missing', { status: 404 }) })
   await resolveSocialDownload(fbUrl, optional); assert.equal(optional.calls[2].body.cftoken, '')
   await assert.rejects(fDownloader.info('https://facebook.com.evil.test/a', { fetchImpl: unavailable }), { code: 'DOWNLOADER_BAD_URL' })
})

test('FDownloader private mode strips session tokens from the uploaded page source', async () => {
   const source = '<html><script>["DTSGInitialData",[],{"token":"SECRET1"}];{"async_get_token":"SECRET2","browser_native_hd_url":"https://video.fbcdn.net/a.mp4"}</script><input type="hidden" name="fb_dtsg" value="SECRET3"></html>'
   const { calls, fetchImpl } = fdFetch()
   await resolveSocialDownload(fbUrl, { fetchImpl, html: source })
   assert.match(calls[0].url, /download-private-video$/); assert.doesNotMatch(calls[2].body.html, /SECRET/); assert.match(calls[2].body.html, /browser_native_hd_url/)
   assert.throws(() => fDownloaderSanitizeSource('hello'), { code: 'DOWNLOADER_BAD_INPUT' })
})

test('Facebook command exposes quality, bitrate, list and private flows interactively', async () => {
   assert.deepEqual(facebookPlugin.command, ['facebook', 'fbmp3', 'fbvn', 'fbprivate']); assert.equal(facebookPlugin.hidden, 'fb')
   assert.deepEqual(parseFacebookArguments([fbUrl, '1080p'], 'fb'), { type: 'video', list: false, quality: '1080p', format: 'mp4' })
   assert.equal(parseFacebookArguments([fbUrl, '320kbps'], 'fbmp3').bitrate, '320'); assert.equal(parseFacebookArguments([fbUrl, 'mp3'], 'fbprivate').type, 'audio')
   assert.throws(() => parseFacebookArguments([fbUrl, 'xyz'], 'fb'), { code: 'DOWNLOADER_BAD_INPUT' })
   const lists = [], sock = { ...socket(), sendList: async (...args) => { lists.push(args) } }, { fetchImpl } = fdFetch(), delivered = []
   const Scrap = { getSocialDownloadInfo: (url, options) => getSocialDownloadInfo(url, { ...options, fetchImpl }), resolveSocialDownload: (url, options) => resolveSocialDownload(url, { ...options, fetchImpl }) }
   const Func = { persistToFile: async url => { delivered.push(url); return '/nonexistent/fb.mp3' }, sendDownloaderMedia: async (m, _sock, _Func, data) => { delivered.push(data.media[0].url) } }
   const run = (command, args, extra = {}) => { const m = message(extra); return facebookPlugin.run(m, { sock, Func, Scrap, isPrefix: '.', command, args }).then(() => m) }
   await run('fb', [fbUrl, 'list'])
   assert.equal(lists[0][1].image, 'https://cdn.example.test/t.jpg?a=1&b=2'); assert.deepEqual(lists[0][1].sections[0].rows.map(row => row.id), ['1080p', '720p', '360p'].map(value => `.fb ${fbUrl} ${value}`))
   assert.equal(lists[0][1].sections[1].rows.length, 5); assert.match(lists[0][1].fallbackText, /\.fbmp3 .* 320/)
   await run('fb', [fbUrl]); assert.equal(delivered.at(-1), 'https://dl.example.test/hd?token=1'); assert.match(lists.at(-1)[1].text, /Terkirim: MP4 720p/)
   await run('fbmp3', [fbUrl, '320']); assert.equal(delivered.at(-1), 'https://dl.example.test/mp3-320'); assert.equal(sock.messages.at(-1)[1].mimetype, 'audio/mpeg')
   const before = delivered.length, quoted = { mimetype: 'text/html', download: async () => Buffer.from('<html>facebook</html>') }
   assert.match((await run('fbprivate', [fbUrl], { isGroup: true, quoted })).replies[0], /chat pribadi/)
   assert.match((await run('fbprivate', [fbUrl])).replies[0], /Ctrl\+U/); assert.equal(delivered.length, before)
   await run('fbprivate', [fbUrl, '360p'], { quoted }); assert.equal(delivered.at(-1), 'https://dl.example.test/sd?token=1')
})

const fdownItem = (badge, name, action, audio) => `<div class="media-item ${audio ? 'media-item--audio' : ''}"><div class="media-item__info"><span class="badge"><svg></svg>${badge}</span> <span class="media-item__quality">${name}</span> <span class="media-item__size">N/A</span> <span class="media-item__ext">${audio ? 'MP3' : 'MP4'}</span></div><div class="media-item__action">${action}</div></div>`
const fdownRender = id => `<button class="btn btn-render" data-media-id="${id}" data-download-url="url-${id}" data-provider="provider-${id}">Render</button>`
const fdownLink = `https://fdown.vn/media/stream/${'a'.repeat(3900)}=`
const fdownHtml = `<img class="media-result__thumb" src="https://cdn.example.test/t.jpg?a=1&amp;b=2"><h3 class="media-result__title">Facebook Video</h3><span class="media-result__duration">4:51</span><div class="media-result__list">
${fdownItem('720p (HD)', 'High Quality', `<a href="${fdownLink}" class="btn btn-download">Download now</a>`)}${fdownItem('360p (SD)', 'Standard Quality', '<a href="/media/stream/sd=" class="btn btn-download">Download now</a>')}
${fdownItem('1080p', 'Best Quality', fdownRender('3'))}${fdownItem('MP3', 'Audio', fdownRender('8'), true)}${fdownItem('MP3', 'Audio', fdownRender('9'), true)}</div>`
const fdownFetch = ({ search, progress = [{ status: 'processing', progress: 40 }, { status: 'completed', download_url: '/media/stream/done=' }] } = {}) => {
   const calls = [], steps = [...progress]
   const fetchImpl = async (input, init) => {
      const url = new URL(input), body = init.body ? JSON.parse(init.body) : null
      if (url.hostname !== 'fdown.vn') return new Response('<title>Just a moment...</title>', { status: 403 })
      calls.push({ path: url.pathname, body, headers: new Headers(init.headers) })
      if (url.pathname === '/en') return new Response('<meta name="csrf-token" content="csrf-1">', { headers: [['set-cookie', 'XSRF-TOKEN=xsrf%3D; path=/; secure'], ['set-cookie', 'session=abc; httponly']] })
      if (url.pathname === '/api/download') return search ? search() : json({ success: true, html: fdownHtml })
      if (url.pathname === '/api/download/render') return json({ success: true, process_id: 'job-1', download_url: 'next-url', provider: 'next-provider' })
      if (url.pathname === '/api/download/progress') return json({ success: true, ...steps.shift() })
      throw new Error(`unexpected ${url}`)
   }
   return { calls, fetchImpl, pollIntervalMs: 1 }
}

test('fdown.vn takes over when FDownloader is blocked and follows its session, render and progress flow', async () => {
   const parsed = parseFdownResult(fdownHtml)
   assert.deepEqual(parsed.formats.map(item => item.formatId), ['video:720', 'video:360', 'video:1080:render', 'audio:default:render', 'audio:default:render:2'])
   assert.equal(parsed.duration, 291); assert.equal(parsed.thumbnail, 'https://cdn.example.test/t.jpg?a=1&b=2')
   const direct = fdownFetch(), data = await resolveSocialDownload(fbUrl, direct)
   assert.equal(data.source, 'fdown'); assert.equal(data.media[0].url, fdownLink)
   const sent = []
   await sendDownloaderMedia(message(), { ...socket(), sendMedia: async (_chat, url) => { sent.push(url) } }, {}, data)
   assert.deepEqual(sent, [fdownLink])
   const { headers, body } = direct.calls[1]
   assert.deepEqual(body, { url: fbUrl }); assert.equal(headers.get('x-csrf-token'), 'csrf-1'); assert.equal(headers.get('x-xsrf-token'), 'xsrf='); assert.equal(headers.get('cookie'), 'XSRF-TOKEN=xsrf%3D; session=abc')
   const info = await getSocialDownloadInfo(fbUrl, fdownFetch())
   assert.equal(info.source, 'fdown'); assert.ok(info.options.every(item => !('url' in item) && !('job' in item)))
   const render = fdownFetch(), high = await resolveSocialDownload(fbUrl, { ...render, quality: '1080p' })
   assert.equal(high.media[0].url, 'https://fdown.vn/media/stream/done='); assert.deepEqual(render.calls[2].body, { download_url: 'url-3', provider: 'provider-3' })
   assert.deepEqual(render.calls.at(-1).body, { process_id: 'job-1', download_url: 'next-url', provider: 'next-provider' })
   const audio = await resolveSocialDownload(fbUrl, { ...fdownFetch(), type: 'audio', bitrate: '320' })
   assert.equal(audio.media[0].type, 'audio'); assert.equal(audio.media[0].format, 'mp3')
   const lists = [], sock = { ...socket(), sendList: async (...args) => { lists.push(args) } }
   await facebookPlugin.run(message(), { sock, Scrap: { getSocialDownloadInfo: url => getSocialDownloadInfo(url, fdownFetch()) }, isPrefix: '.', command: 'fb', args: [fbUrl, 'list'] })
   assert.equal(lists[0][1].footer, 'Sumber: fdown.vn'); assert.equal(lists[0][1].sections[0].rows.length, 3)
})

test('fdown.vn reports refusals clearly and never receives private page sources', async () => {
   const run = (search, extra) => fdown.info(fbUrl, { ...fdownFetch({ search }), ...extra })
   await assert.rejects(run(() => new Response('<title>Attention Required! | Cloudflare</title>', { status: 403 })), { code: 'DOWNLOADER_BLOCKED', provider: 'fdown' })
   await assert.rejects(run(() => json({ d: 'ZW5jcnlwdGVk' })), { code: 'DOWNLOADER_BLOCKED' })
   await assert.rejects(run(() => json({ success: false, code: 'turnstile_required' }, 403)), /Turnstile/)
   await assert.rejects(run(() => json({}, 429)), /satu menit/)
   await assert.rejects(run(() => json({ message: 'x', errors: { url: ['Invalid link'] } }, 422)), /Invalid link/)
   await assert.rejects(run(() => json({ success: true, html: '<p></p>' })), { code: 'DOWNLOADER_UNAVAILABLE' })
   await assert.rejects(fdown.download(fbUrl, { ...fdownFetch({ progress: [{ status: 'failed' }] }), formatId: 'video:1080:render' }), /gagal memproses/)
   await assert.rejects(fdown.download(fbUrl, { ...fdownFetch({ progress: Array(200).fill({ status: 'processing' }) }), formatId: 'video:1080:render', convertTimeoutMs: 20 }), { code: 'DOWNLOADER_TIMEOUT' })
   await assert.rejects(resolveSocialDownload(fbUrl, fdownFetch({ search: () => json({ d: 'x' }) })), error => error.code === 'DOWNLOADER_BLOCKED' && /FDownloader[^]*Cadangan: fdown\.vn/.test(error.message))
   const secret = fdownFetch()
   await assert.rejects(resolveSocialDownload(fbUrl, { ...secret, html: '<html>facebook</html>' }), { code: 'DOWNLOADER_BLOCKED' }); assert.equal(secret.calls.length, 0)
})
