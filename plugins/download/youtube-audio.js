import { unlink } from 'node:fs/promises'
import { downloadLimit } from '../../lib/http.js'
import { reportError } from '../../lib/runtime.js'
import { DownloaderError, downloaderDuration, downloaderFilename, downloaderSelection, downloaderUrls, youtubeDownloaderId, youtubeDownloaderPlaylistId } from '../../lib/scrapers/downloader-utils.js'
import { realY2mate } from '../../lib/scrapers/real-y2mate.js'
import { ytDownloaderHub } from '../../lib/scrapers/ytdownloaderhub.js'
import { getYouTubeInfo, getYouTubePlaylist, getYouTubeQualities, resolveYouTubeDownload } from '../../lib/scrapers/downloader.js'

const AUDIO = ['mp3', 'wav', 'm4a', 'ogg', 'opus', 'flac'], VIDEO = ['mp4', 'webm', 'mkv']
const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska' }
const error = (message, code = 'DOWNLOADER_BAD_INPUT') => new DownloaderError(code, message)
const qualityToken = /^(?:auto|highest|list|4k|\d{3,4}p?)$/i
const bitrateToken = /^(?:auto|highest|\d{2,4})(?:k|kbps)?$/i
const api = (Scrap, name, fallback) => Scrap?.[name] || fallback
const quotedText = m => [m?.quoted?.body, m?.quoted?.text].filter(Boolean).join(' ')
const inputFrom = (text, m) => downloaderUrls(text)[0] || downloaderUrls(quotedText(m))[0] || String(`${text || ''} ${quotedText(m)}`).trim().split(/\s+/).find(token => youtubeDownloaderId(token)) || ''
const flag = (token, next) => {
   const match = token.match(/^--([a-z-]+)(?:=(.*))?$/i)
   if (!match) return null
   return { key: match[1].toLowerCase(), value: match[2] ?? next }
}
const parseOptions = (text = '', type = 'video') => {
   const tokens = String(text).trim().split(/\s+/).filter(Boolean), output = { input: '', type, format: type === 'audio' ? 'mp3' : 'mp4', ...(type === 'video' ? { quality: '720p' } : {}) }
   for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i], option = flag(token, tokens[i + 1])
      if (option) {
         if (['format', 'quality', 'bitrate', 'url'].includes(option.key)) {
            if (!option.value || option.value.startsWith('--')) throw error(`Nilai --${option.key} diperlukan.`)
            if (option.key === 'url') output.input = option.value.replace(/[),.!?;]+$/, '')
            else output[option.key] = option.value.toLowerCase()
            if (!token.includes('=')) i++
         } else if (option.key === 'audio' || option.key === 'video') { output.type = option.key; if (option.key === 'audio' && !AUDIO.includes(output.format)) output.format = 'mp3'; if (option.key === 'video' && !VIDEO.includes(output.format)) output.format = 'mp4'; if (option.key === 'video') output.quality ||= '720p'; else delete output.quality }
         else throw error(`Opsi tidak dikenal: ${token}.`)
      } else if (/^https?:\/\//i.test(token) || youtubeDownloaderId(token)) { if (!output.input) output.input = token.replace(/[),.!?;]+$/, '') }
      else if (AUDIO.includes(token.toLowerCase()) || VIDEO.includes(token.toLowerCase())) output.format = token.toLowerCase()
      else if (output.type === 'audio' && bitrateToken.test(token)) output.bitrate = token.toLowerCase()
      else if (qualityToken.test(token)) output.quality = token.toLowerCase()
      else throw error(`Argumen tidak dikenal: ${token}.`)
   }
   if (output.type === 'audio' && !AUDIO.includes(output.format)) throw error(`Format audio: ${AUDIO.join(', ')}.`)
   if (output.type === 'video' && !VIDEO.includes(output.format)) throw error(`Format video: ${VIDEO.join(', ')}.`)
   if (output.type === 'audio' && output.quality && output.quality !== 'list') {
      if (!bitrateToken.test(output.quality)) throw error('Gunakan kualitas audio numerik (contoh: 128 atau 192kbps).')
      output.bitrate ||= output.quality; delete output.quality
   }
   if (output.type === 'video' && output.quality && !qualityToken.test(output.quality)) throw error('Gunakan kualitas video seperti 720p, 1080p, auto, highest, atau list.')
   return output
}
const parseList = (text = '') => {
   const tokens = String(text).trim().split(/\s+/).filter(Boolean), output = { input: '', page: 1, send: [], type: 'audio', format: 'mp3' }
   for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i], option = flag(token, tokens[i + 1])
      if (option) {
         if (option.key === 'page' || option.key === 'halaman') {
            if (!/^\d+$/.test(option.value || '') || Number(option.value) < 1 || Number(option.value) > 1000) throw error('Halaman harus 1–1000.')
            output.page = Number(option.value); if (!token.includes('=')) i++
         } else if (option.key === 'send' || option.key === 'kirim') {
            const hasSelection = option.value && !option.value.startsWith('--') && /^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(option.value)
            const selection = token.includes('=') ? option.value : hasSelection ? option.value : '1'
            output.send = [...new Set([...output.send, ...downloaderSelection(selection)])]
            if (output.send.length > 3) throw error('Maksimal 3 item per perintah.')
            if (hasSelection && !token.includes('=')) i++
         } else if (option.key === 'audio' || option.key === 'video') { output.type = option.key; if (option.key === 'audio' && !AUDIO.includes(output.format)) output.format = 'mp3'; if (option.key === 'video' && !VIDEO.includes(output.format)) output.format = 'mp4'; if (option.key === 'video') output.quality ||= '720p'; else delete output.quality }
         else if (option.key === 'format' || option.key === 'quality' || option.key === 'bitrate') {
            if (!option.value || option.value.startsWith('--')) throw error(`Nilai --${option.key} diperlukan.`)
            output[option.key] = option.value.toLowerCase(); if (!token.includes('=')) i++
         } else if (option.key !== 'list') throw error(`Opsi tidak dikenal: ${token}.`)
      } else if (!output.input && (/^https?:\/\//i.test(token) || youtubeDownloaderPlaylistId(token))) output.input = token.replace(/[),.!?;]+$/, '')
      else throw error(`Argumen tidak dikenal: ${token}.`)
   }
   return output
}
const parseMulti = (text = '') => {
   const urls = downloaderUrls(text), tokens = String(text).trim().split(/\s+/).filter(Boolean), output = { urls, type: 'video', format: 'mp4', quality: '720p' }
   for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i], option = flag(token, tokens[i + 1])
      if (option) {
         if (option.key === 'audio' || option.key === 'video') { output.type = option.key; if (option.key === 'audio' && !AUDIO.includes(output.format)) output.format = 'mp3'; if (option.key === 'video' && !VIDEO.includes(output.format)) output.format = 'mp4'; if (option.key === 'video') output.quality ||= '720p'; else delete output.quality }
         else if (['format', 'quality', 'bitrate'].includes(option.key)) { if (!option.value || option.value.startsWith('--')) throw error(`Nilai --${option.key} diperlukan.`); output[option.key] = option.value.toLowerCase(); if (!token.includes('=')) i++ }
         else throw error(`Opsi tidak dikenal: ${token}.`)
      } else if (youtubeDownloaderId(token) && !/^https?:\/\//i.test(token)) { const url = `https://www.youtube.com/watch?v=${youtubeDownloaderId(token)}`; if (!urls.includes(url)) urls.push(url) }
      else if (!/^https?:\/\//i.test(token)) throw error(`Argumen tidak dikenal: ${token}.`)
   }
   output.urls = [...new Set(urls.map(url => {
      const id = youtubeDownloaderId(url)
      if (!id) throw error('Gunakan URL YouTube/Shorts atau ID video 11 karakter.', 'DOWNLOADER_BAD_URL')
      return `https://www.youtube.com/watch?v=${id}`
   }))]
   if (output.urls.length > 3) throw error('Maksimal 3 URL YouTube per perintah.')
   return output
}
const parseCut = (text = '') => {
   const tokens = String(text).trim().split(/\s+/).filter(Boolean), input = tokens.find(token => /^https?:\/\//i.test(token) || youtubeDownloaderId(token))
   const times = tokens.filter(token => token !== input && /^(?:\d+(?::\d{1,2}){0,2})(?:\.\d+)?$/.test(token)).map(downloaderDuration)
   if (!input || times.length !== 2 || times.some(value => value == null)) throw error('Contoh: .ytcut <url> 00:10 00:25 (maks. 60 detik).')
   if (times[0] < 0 || times[1] <= times[0] || times[1] - times[0] > 60 || times[1] > 7200) throw error('Potongan harus 1–60 detik, dalam 2 jam pertama.')
   return { input, start: times[0], end: times[1], duration: times[1] - times[0] }
}
const cleanup = async paths => { for (const path of paths) if (path) await unlink(path).catch(error => reportError('YouTube cleanup', error)) }
const sendDocument = async (m, sock, Func, data, format) => {
   const owned = []
   try {
      const source = Func?.persistToFile ? await Func.persistToFile(data.downloadUrl, { maxBytes: downloadLimit() }) : data.downloadUrl
      if (source !== data.downloadUrl) owned.push(source)
      return await sock.sendMessage(m.chat, { document: { url: source }, mimetype: MIME[format] || 'application/octet-stream', fileName: downloaderFilename(data.filename || data.title || 'youtube', format), caption: data.title || undefined }, { quoted: m })
   } finally { await cleanup(owned) }
}
const sendResult = async (m, sock, Func, data, options = {}) => {
   const caption = (fallback) => {
      const title = data.title || fallback
      if (data.provider !== 'vidsave') return title
      return [title, ...(data.quality ? [`Kualitas: ${data.quality}`] : []), ...(data.availableQualities?.length ? [`Tersedia: ${data.availableQualities.join(', ')}`] : [])].join('\n')
   }
   if (data.type === 'audio' && data.format === 'mp3' && !options.document) return sock.sendMedia(m.chat, data.downloadUrl, caption('YouTube audio'), m, { audio: true })
   if (data.type === 'video' && data.format === 'mp4' && !options.document) return sock.sendMedia(m.chat, data.downloadUrl, caption('YouTube video'), m, { type: 'video', mimetype: 'video/mp4', fileName: downloaderFilename(data.filename || data.title || 'youtube', 'mp4'), toStream: true })
   return sendDocument(m, sock, Func, data, data.format || (data.type === 'audio' ? 'mp3' : 'mp4'))
}
const replyError = async (m, cause) => {
   if (cause instanceof DownloaderError) return m.reply('❌ ' + cause.message)
   if (cause?.code === 'DOWNLOAD_LIMIT') return m.reply('❌ Media melebihi batas unduhan bot. Coba kualitas lebih rendah.')
   reportError('YouTube downloader', cause)
   return m.reply('❌ Fitur YouTube gagal diproses. Coba lagi nanti.')
}
const usage = (prefix, command) => `📥 *YouTube downloader*\n${prefix}${command} <url|id> [format] [kualitas]\nContoh: ${prefix}ytmp3 https://youtu.be/jNQXAC9IVRw\n${prefix}ytmp4 https://youtu.be/jNQXAC9IVRw 720p\nAudio: mp3, wav, m4a, ogg, opus, flac. Video: mp4, webm, mkv.\nKualitas: auto, highest, list; audio juga menerima bitrate numerik.`

const downloadPlugin = {
   command: ['ytmp3', 'ytmp4'], hidden: ['yta', 'ytaudio', 'ytv', 'ytvideo', 'ytmp4dl', 'ytdl'], category: 'download', limit: 1,
   async run(m, { sock, Func, Scrap, isPrefix = '.', command = 'ytmp3', text = '', args = [] }) {
      const type = ['ytmp3', 'yta', 'ytaudio'].includes(command) ? 'audio' : 'video'
      try {
         const options = parseOptions(text || args.join(' '), type)
         options.input ||= inputFrom(text || args.join(' '), m)
         if (!options.input) return m.reply(usage(isPrefix, command))
         await m.react?.('🕒')
         if (options.quality === 'list' || options.bitrate === 'list') {
            const listing = await api(Scrap, 'getYouTubeQualities', getYouTubeQualities)(options.input, options)
            const qualities = Array.isArray(listing?.qualities) ? listing.qualities : []
            if (!qualities.length) return m.reply(`❌ Tidak ada kualitas ${type === 'audio' ? 'audio' : 'video'} yang tersedia untuk tautan ini.`)
            return m.reply(`${type === 'audio' ? '🎧 *Bitrate audio tersedia*' : '🎥 *Kualitas video tersedia*'}\n${qualities.map(value => `• ${value}`).join('\n')}\n\nGunakan: ${isPrefix}${command} ${options.input} <${type === 'audio' ? 'bitrate' : 'kualitas'}>`)
         }
         const data = await api(Scrap, 'resolveYouTubeDownload', resolveYouTubeDownload)(options.input, options)
         return sendResult(m, sock, Func, data)
      } catch (cause) { return replyError(m, cause) }
   }
}

const infoPlugin = {
   command: 'ytinfo', hidden: ['ytmetadata', 'youtubeinfo'], category: 'download', limit: 1,
   async run(m, { Scrap, isPrefix = '.', text = '' }) {
      try {
         const tokens = String(text).trim().split(/\s+/).filter(Boolean), input = tokens.find(token => /^https?:\/\//i.test(token) || youtubeDownloaderId(token)) || inputFrom('', m)
         if (!input) return m.reply(`Contoh: ${isPrefix}ytinfo <url|id> [--policy] [--blocked]`)
         const data = await api(Scrap, 'getYouTubeInfo', getYouTubeInfo)(input)
         const lines = [`🎬 *YouTube info*`, data.title || 'Tanpa judul', data.authorName ? `Channel: ${data.authorName}` : null, data.duration != null ? `Durasi: ${data.duration}s` : null, data.thumbnailUrl ? data.thumbnailUrl : null, data.source ? `Sumber: ${data.source}` : null].filter(Boolean)
         const real = Scrap?.realY2mate || realY2mate
         if (tokens.includes('--policy')) { const policy = await real.appPolicy(input); lines.push(`App wajib: ${policy.appRequired ? 'ya' : 'tidak'}${policy.code ? ` (${policy.code})` : ''}`) }
         if (tokens.includes('--blocked')) { const blocked = await real.checkBlocked(input); lines.push(`DMCA: ${blocked.blocked ? 'diblokir' : 'tidak diblokir'}${blocked.message ? ` — ${blocked.message}` : ''}`) }
         return m.reply(lines.join('\n'))
      } catch (cause) { return replyError(m, cause) }
   }
}

const playlistPlugin = {
   command: 'ytplaylist', hidden: ['ytpl', 'playlistdl', 'ytplaylistdl'], category: 'download', limit: 1,
   async run(m, { sock, Func, Scrap, isPrefix = '.', command = 'ytplaylist', text = '' }) {
      try {
         const options = parseList(text); options.input ||= downloaderUrls(quotedText(m))[0] || quotedText(m).split(/\s+/).find(token => youtubeDownloaderPlaylistId(token)) || ''
         if (!options.input) return m.reply(`Contoh: ${isPrefix}${command} <url|id> [--page 2] [--send 1,3-4] [--video|--audio] (default MP3)`)
         const data = await api(Scrap, 'getYouTubePlaylist', getYouTubePlaylist)(options.input)
         if (!data.items.length) return m.reply('❌ Playlist kosong atau tidak tersedia.')
         if (options.send.length) {
            const selected = options.send.map(number => data.items[number - 1]).filter(Boolean), failed = []
            if (!selected.length) return m.reply('❌ Nomor playlist tidak tersedia.')
            await m.react?.('🕒')
            for (const item of selected) {
               try { const result = await api(Scrap, 'resolveYouTubeDownload', resolveYouTubeDownload)(item.url, options); await sendResult(m, sock, Func, result) }
               catch (cause) { failed.push(item.title || item.id); if (!(cause instanceof DownloaderError)) reportError('YouTube playlist', cause) }
            }
            if (failed.length) return m.reply(`⚠️ Gagal mengunduh: ${failed.join(', ')}.`)
            return
         }
         const pageSize = 10, pages = Math.ceil(data.items.length / pageSize)
         if (options.page > pages) return m.reply(`❌ Halaman tidak tersedia. Total ${pages} halaman.`)
         const items = data.items.slice((options.page - 1) * pageSize, options.page * pageSize)
         return m.reply(`📋 *${data.title || 'YouTube playlist'}*\nTotal: ${data.items.length} • Halaman ${options.page}/${pages}\n\n` + items.map((item, index) => `${(options.page - 1) * pageSize + index + 1}. ${item.title || item.id}`).join('\n') + `\n\nUnduh: ${isPrefix}${command} ${data.id} --send ${(options.page - 1) * pageSize + 1}${items[1] ? `,${(options.page - 1) * pageSize + 2}` : ''}`)
      } catch (cause) { return replyError(m, cause) }
   }
}

const multiPlugin = {
   command: 'ytmulti', hidden: ['ytmulti-dl', 'youtubemulti'], category: 'download', limit: 1,
   async run(m, { sock, Func, Scrap, isPrefix = '.', text = '' }) {
      try {
         const options = parseMulti(text)
         if (!options.urls.length) return m.reply(`Contoh: ${isPrefix}ytmulti <url1> <url2> [--audio] (maks. 3)`)
         await m.react?.('🕒')
         const failed = []
         for (const url of options.urls) {
            try { const data = await api(Scrap, 'resolveYouTubeDownload', resolveYouTubeDownload)(url, options); await sendResult(m, sock, Func, data) }
            catch (cause) { failed.push(url); if (!(cause instanceof DownloaderError)) reportError('YouTube multi', cause) }
         }
         if (failed.length) return m.reply(`⚠️ ${failed.length} URL gagal diproses.`)
      } catch (cause) { return replyError(m, cause) }
   }
}

const cutPlugin = {
   command: 'ytcut', hidden: ['ytclip', 'youtubecut'], category: 'download', limit: 1,
   async run(m, { sock, Func, Scrap, isPrefix = '.', text = '' }) {
      const owned = []
      try {
         const quotedInput = inputFrom('', m)
         const options = parseCut(!inputFrom(text, {}) && quotedInput ? `${text} ${quotedInput}` : text)
         if (!Func?.persistToFile || !Func?.ffmpeg) return m.reply('❌ FFmpeg tidak tersedia untuk pemotongan.')
         await m.react?.('🕒')
         const data = await api(Scrap, 'resolveYouTubeDownload', resolveYouTubeDownload)(options.input, { type: 'video', format: 'mp4', quality: '720p' })
         const input = await Func.persistToFile(data.downloadUrl, { maxBytes: downloadLimit() }); if (input !== data.downloadUrl) owned.push(input)
         if (Func.probeMedia) { const probe = await Func.probeMedia(input); const duration = Number(probe?.format?.duration); if (Number.isFinite(duration) && options.end > duration) throw error('Waktu akhir melebihi durasi video.') }
         const output = await Func.ffmpeg(input, ['-ss', String(options.start)], ['-t', String(options.duration), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-movflags', '+faststart'], 'mp4'); owned.push(output)
         return await sock.sendMedia(m.chat, output, `${data.title || 'YouTube'} • ${options.start}–${options.end}s`, m, { type: 'video', mimetype: 'video/mp4', fileName: downloaderFilename(`${data.title || 'youtube'}-clip`, 'mp4'), toStream: true })
      } catch (cause) { if (cause instanceof DownloaderError && cause.message.startsWith('Contoh:')) return m.reply(`Contoh: ${isPrefix}ytcut <url> 00:10 00:25 (maks. 60 detik).`); return replyError(m, cause) }
      finally { await cleanup(owned) }
   }
}

const formatsPlugin = {
   command: 'ytformats', hidden: ['ytformat', 'youtubeformats'], category: 'download', limit: false,
   async run(m, { Scrap }) {
      const real = Scrap?.realY2mate || realY2mate, formats = real.formats(), limits = (Scrap?.ytDownloaderHub || ytDownloaderHub).limits()
      return m.reply('📥 *Format YouTube*\n' + formats.audio.map(item => `Audio: ${item.format} (${item.bitrates.join(', ')})`).join('\n') + '\n' + formats.video.map(item => `Video: ${item.format} (${item.qualities.join(', ')})`).join('\n') + `\n\nYTDownloaderHub: MP3/M4A, maksimal ${limits.maxFileMb} MB / ${limits.maxDurationHours} jam (situs); bot mengikuti batas unduhan konfigurasi. YouTube di Hub sering dijeda; TikTok Hub tidak aktif.`)
   }
}

const statusPlugin = {
   command: 'ytstatus', hidden: ['ytdownloaderstatus'], category: 'download', limit: false,
   async run(m, { Scrap, text = '' }) {
      const real = Scrap?.realY2mate || realY2mate, hub = Scrap?.ytDownloaderHub || ytDownloaderHub, flags = String(text).toLowerCase().split(/\s+/)
      const calls = [hub.health().then(value => `Hub: ${value.ok === false ? 'tidak aktif' : 'merespons'}`).catch(() => 'Hub: tidak merespons')]
      if (flags.includes('--features')) calls.push(real.allowedFeatures().then(value => `Fitur negara: ${value.allowedFeatures.join(', ') || '-'}${value.country ? ` (${value.country})` : ''}`).catch(() => 'Fitur negara: tidak tersedia'))
      if (flags.includes('--vpn')) calls.push(real.vpnStatus().then(value => `VPN: ${value.blocked ? 'diblokir' : 'tidak diblokir'}${value.country ? ` (${value.country})` : ''}`).catch(() => 'VPN: tidak tersedia'))
      if (flags.includes('--pricing')) calls.push(real.pricing().then(value => `Harga: ${value.plans.map(plan => `${plan.id}: ${plan.price ?? '-'}`).join(', ') || '-'}`).catch(() => 'Harga: tidak tersedia'))
      const results = await Promise.all(calls)
      return m.reply('📥 *Status downloader*\n' + results.join('\n') + '\nYouTube Hub: sering dijeda; TikTok Hub: tidak aktif. Gunakan .ytformats untuk format.')
   }
}

export { parseOptions as parseYouTubeDownloadArguments, parseList as parseYouTubePlaylistArguments, parseMulti as parseYouTubeMultiArguments, parseCut as parseYouTubeCutArguments }
export default [downloadPlugin, infoPlugin, playlistPlugin, multiPlugin, cutPlugin, formatsPlugin, statusPlugin]
