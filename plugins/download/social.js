import { reportError } from '../../lib/runtime.js'
import { DownloaderError, downloaderUrls } from '../../lib/scrapers/downloader-utils.js'
import { getSocialDownloadInfo, resolveSocialDownload } from '../../lib/scrapers/downloader.js'
import { ytDownloaderHub } from '../../lib/scrapers/ytdownloaderhub.js'
import { sendDownloaderMedia } from '../../lib/functions/downloader.js'

const api = (Scrap, name, fallback) => Scrap?.[name] || fallback
const send = (Func, ...args) => (Func?.sendDownloaderMedia || sendDownloaderMedia)(...args)
const quoted = m => [m?.quoted?.body, m?.quoted?.text].filter(Boolean).join(' ')
const input = (text, m) => downloaderUrls(text)[0] || downloaderUrls(quoted(m))[0] || ''
const parse = (text = '') => {
   const tokens = String(text).trim().split(/\s+/).filter(Boolean), options = { url: '', type: 'video', format: 'mp4', info: false }
   const audioFormats = ['mp3', 'm4a', 'wav', 'ogg', 'opus', 'flac'], videoFormats = ['mp4', 'webm', 'mkv']
   let explicitType = false
   for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i], match = token.match(/^--([a-z-]+)(?:=(.*))?$/i)
      if (match) {
         const key = match[1].toLowerCase(), value = match[2] ?? tokens[i + 1]
         if (key === 'info') options.info = true
         else if (key === 'audio' || key === 'video') { explicitType = true; options.type = key; if (key === 'audio' && !audioFormats.includes(options.format)) options.format = 'mp3'; if (key === 'video' && !videoFormats.includes(options.format)) options.format = 'mp4' }
         else if (['format', 'quality', 'format-id'].includes(key)) { if (!value || value.startsWith('--')) throw new DownloaderError('DOWNLOADER_BAD_INPUT', `Nilai --${key} diperlukan.`); options[key === 'format-id' ? 'formatId' : key] = value.toLowerCase(); if (!token.includes('=')) i++ }
         else throw new DownloaderError('DOWNLOADER_BAD_INPUT', `Opsi tidak dikenal: ${token}.`)
      } else if (token.toLowerCase() === 'info') options.info = true
      else if (/^https?:\/\//i.test(token)) options.url = token.replace(/[),.!?;]+$/, '')
      else throw new DownloaderError('DOWNLOADER_BAD_INPUT', `Argumen tidak dikenal: ${token}.`)
   }
   if (audioFormats.includes(options.format) && !explicitType) options.type = 'audio'
   if (explicitType && ((options.type === 'audio' && !audioFormats.includes(options.format)) || (options.type === 'video' && !videoFormats.includes(options.format)))) throw new DownloaderError('DOWNLOADER_BAD_FORMAT', 'Format tidak sesuai dengan jenis media yang diminta.')
   return options
}
const replyError = async (m, error) => {
   if (error instanceof DownloaderError) return m.reply('❌ ' + error.message)
   if (error?.code === 'DOWNLOAD_LIMIT') return m.reply('❌ Media melebihi batas unduhan bot.')
   reportError('Social downloader', error)
   return m.reply('❌ Downloader gagal diproses. Coba lagi nanti.')
}
const help = prefix => `📥 *Social downloader*\n${prefix}socialdl <url> [--info] [--audio] [--format mp3|m4a|mp4] [--quality 720p]\nPlatform: Facebook, Instagram, X/Twitter, Pinterest, Reddit, YouTube. TikTok memakai TikWM Rocky, bukan YTDownloaderHub.`

const socialPlugin = {
   command: 'socialdl', hidden: ['alldl', 'socialdownload'], category: 'download', limit: 1,
   async run(m, { sock, Func, Scrap, isPrefix = '.', text = '' }) {
      try {
         const options = parse(text); options.url ||= input('', m)
         if (!options.url) return m.reply(help(isPrefix))
         if (options.info) {
            const data = await api(Scrap, 'getSocialDownloadInfo', getSocialDownloadInfo)(options.url)
            const lines = [`📥 *${data.platform || 'Social'}*`, data.title || 'Tanpa judul', data.uploader ? `Uploader: ${data.uploader}` : null, data.duration != null ? `Durasi: ${data.duration}s` : null, '', ...(data.options || []).slice(0, 15).map(option => `• ${option.label || option.formatId} — ${option.formatId}${option.filesizeMb != null ? ` (${option.filesizeMb} MB)` : ''}`)]
            return m.reply(lines.filter(value => value !== null).join('\n'))
         }
         await m.react?.('🕒')
         const data = await api(Scrap, 'resolveSocialDownload', resolveSocialDownload)(options.url, options)
         return send(Func, m, sock, Func, data, { audio: options.type === 'audio', all: true })
      } catch (error) { return replyError(m, error) }
   }
}

const redditPlugin = {
   command: 'reddit', hidden: ['redditdl', 'reddl'], category: 'download', limit: 1,
   async run(m, { sock, Func, Scrap, isPrefix = '.', command = 'reddit', text = '' }) {
      try {
         const url = input(text, m)
         if (!url) return m.reply(`Contoh: ${isPrefix}${command} https://www.reddit.com/r/.../comments/...`)
         if (ytDownloaderHub.detect(url) !== 'reddit') return m.reply('❌ Gunakan URL Reddit yang valid.')
         await m.react?.('🕒')
         const data = await api(Scrap, 'resolveSocialDownload', resolveSocialDownload)(url, { type: 'video', format: 'mp4' })
         return send(Func, m, sock, Func, data, { all: true })
      } catch (error) { return replyError(m, error) }
   }
}

export { parse as parseSocialDownloadArguments }
export default [socialPlugin, redditPlugin]
