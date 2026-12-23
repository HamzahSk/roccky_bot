import { unlink } from 'node:fs/promises'
import { isURL } from '../../lib/functions/common.js'
import { getSocialDownloadInfo, resolveSocialDownload } from '../../lib/scrapers/downloader.js'
import { sendDownloaderMedia } from '../../lib/functions/downloader.js'
import { DownloaderError, downloaderError, downloaderTimestamp, downloaderUrls } from '../../lib/scrapers/downloader-utils.js'
import { ytDownloaderHub } from '../../lib/scrapers/ytdownloaderhub.js'
import { reportError } from '../../lib/runtime.js'

const EXAMPLE = 'https://www.facebook.com/share/v/17n6DAqTfJ/'
const usage = (prefix, command) => command === 'fbprivate'
   ? `🔒 *Video Facebook privat*\n\n1. Buka video di browser yang sudah login, tekan Ctrl+U.\n2. Simpan source halaman sebagai file .html atau .txt, lalu kirim ke chat pribadi bot.\n3. Balas file itu dengan: ${prefix}fbprivate <url> [720p | mp3]\n\n⚠️ Source halaman bisa memuat data akun Anda dan akan dikirim ke FDownloader.net. Token sesi dihapus lebih dulu, tetapi gunakan hanya jika Anda setuju dan berhak mengunduh videonya.`
   : `👉🏻 *Example*: ${prefix + command} ${EXAMPLE}\n\n🎬 ${prefix}fb <url> [360p | 720p | 1080p | highest]\n🎵 ${prefix}fbmp3 <url> [128 | 192 | 256 | 320]\n🎙️ ${prefix}fbvn <url>\n📋 ${prefix}fb <url> list — semua kualitas\n🔒 ${prefix}fbprivate — video privat`

export const parseFacebookArguments = (args = [], command = 'facebook') => {
   const options = { type: ['fbmp3', 'fbvn'].includes(command) ? 'audio' : 'video', list: false }
   for (const token of args.map(value => String(value).toLowerCase()).filter(value => value && !/^https?:\/\//.test(value))) {
      if (['list', 'info'].includes(token)) options.list = true
      else if (command === 'fbprivate' && ['mp3', 'mp4'].includes(token)) options.type = token === 'mp3' ? 'audio' : 'video'
      else if (['auto', 'highest'].includes(token)) options.quality = token
      else if (options.type === 'audio' && /^\d{2,3}(?:k|kbps)?$/.test(token)) options.bitrate = String(parseInt(token, 10))
      else if (options.type === 'video' && /^(?:\d{3,4}p?|[248]k)$/.test(token)) options.quality = /^\d+$/.test(token) ? `${token}p` : token
      else throw downloaderError('DOWNLOADER_BAD_INPUT', `Pilihan tidak dikenal: ${token}. Gunakan ${options.type === 'audio' ? '128, 192, 256, atau 320' : '360p, 720p, 1080p, highest, atau list'}.`)
   }
   return { ...options, format: options.type === 'audio' ? 'mp3' : 'mp4' }
}

const describe = data => [data.title || 'Video Facebook', data.duration != null ? `⏱️ ${downloaderTimestamp(data.duration)}` : null].filter(Boolean).join('\n')
const sendMenu = async (m, sock, data, url, prefix, { sent, image } = {}) => {
   const rows = kind => {
      const seen = new Set()
      return (data.options || []).filter(item => item.kind === kind && item.formatId !== 'audio:original').flatMap(item => {
         const value = kind === 'video' ? item.qualityHeight && `${item.qualityHeight}p` : item.bitrate && String(item.bitrate)
         if (!value || seen.has(value)) return []
         seen.add(value)
         return [{ title: item.label, description: item.render ? 'Diproses di server, perlu waktu lebih lama' : 'Langsung', id: `${prefix}${kind === 'video' ? 'fb' : 'fbmp3'} ${url} ${value}` }]
      }).slice(0, 10)
   }
   const audio = rows('audio')
   const sections = [
      { title: '🎬 Video MP4', rows: rows('video') },
      { title: '🎵 Audio', rows: [...(audio.length ? audio : [{ title: 'MP3', description: 'Audio dari video', id: `${prefix}fbmp3 ${url}` }]), { title: 'Voice note', description: 'Kirim sebagai pesan suara', id: `${prefix}fbvn ${url}` }] }
   ].filter(section => section.rows.length)
   const header = '📥 Facebook Downloader', text = `${sent ? `✅ Terkirim: ${sent}\n` : ''}${describe(data)}\n\nPilih kualitas atau format lain:`
   const fallbackText = [header, text, ...sections.flatMap(section => [`*${section.title}*`, ...section.rows.map(row => `• ${row.title}: ${row.id}`)])].join('\n')
   if (typeof sock.sendList !== 'function') return m.reply(fallbackText)
   return sock.sendList(m.chat, { header, text, footer: `Sumber: ${data.source === 'fdown' ? 'fdown.vn' : 'FDownloader.net'}`, title: 'Pilih format', sections, fallbackText, quoted: m, ...(image ? { image } : {}) })
}
// Site MP3 files keep the requested bitrate; the shared sender would re-encode them.
const sendMp3 = async (m, sock, Func, url) => {
   const file = await Func.persistToFile(url)
   try { return await sock.sendMessage(m.chat, { audio: { url: file }, mimetype: 'audio/mpeg', ptt: false }, { quoted: m }) }
   finally { await unlink(file).catch(error => reportError('Facebook cleanup', error)) }
}

export default {
   command: ['facebook', 'fbmp3', 'fbvn', 'fbprivate'],
   hidden: 'fb',
   category: 'download',
   async run(m, {
      sock, Func, Scrap, isPrefix, command, args = []
   }) {
      const prefix = isPrefix || ''
      try {
         const url = downloaderUrls(args.join(' '))[0] || downloaderUrls(m.quoted?.body)[0] || downloaderUrls(m.quoted?.text)[0] || args[0]
         if (!url) return m.reply(usage(prefix, command))
         if (!isURL(url) || ytDownloaderHub.detect(url) !== 'facebook') return m.reply('❌ Invalid URL.')
         const { list, ...options } = parseFacebookArguments(args, command)
         const isPrivate = command === 'fbprivate'
         if (isPrivate) {
            if (m.isGroup) return m.reply('🔒 Demi privasi, gunakan perintah ini di chat pribadi bot.')
            if (!['text/html', 'text/plain'].includes(String(m.quoted?.mimetype || '').split(';')[0]) || typeof m.quoted.download !== 'function') return m.reply(usage(prefix, command))
            options.html = (await m.quoted.download()).toString('utf8')
         }
         await m.react('🕒')
         if (list) {
            const data = await (Scrap?.getSocialDownloadInfo || getSocialDownloadInfo)(url, options)
            if (isPrivate) return m.reply(`🔒 ${describe(data)}\n\n${data.options.map(item => `• ${item.label}`).join('\n')}\n\nBalas file yang sama: ${prefix}fbprivate <url> <kualitas | mp3>`)
            return sendMenu(m, sock, data, url, prefix, { image: data.thumbnail })
         }
         const data = await (Scrap?.resolveSocialDownload || resolveSocialDownload)(url, options)
         const item = data.media?.[0]
         const sent = options.type === 'audio' && command !== 'fbvn' && item?.format === 'mp3' && Func?.persistToFile
            ? await sendMp3(m, sock, Func, item.url)
            : await (Func?.sendDownloaderMedia || sendDownloaderMedia)(m, sock, Func, data, { audio: options.type === 'audio' && command !== 'fbvn', ptt: command === 'fbvn', caption: 'Video Facebook' })
         if (!isPrivate && data.options?.length) {
            const label = command === 'fbvn' ? 'Voice note' : options.type === 'audio' ? `MP3${item?.format === 'mp3' && item.quality !== 'original' ? ` ${item.quality || ''}` : ''}` : `MP4 ${item?.quality || ''}`
            // The media is already delivered; a failed optional menu must not report a failed download.
            await sendMenu(m, sock, data, url, prefix, { sent: label.trim() }).catch(error => reportError('Facebook format menu', error))
         }
         return sent
      }
      catch (error) {
         if (!(error instanceof DownloaderError)) reportError('Facebook downloader', error)
         const reason = error instanceof DownloaderError ? error.message : error?.code === 'DOWNLOAD_LIMIT' ? 'Media melebihi batas unduhan bot. Coba kualitas lebih rendah.' : 'Failed to download Facebook media.'
         await m.reply(`❌ ${reason}${error?.code === 'DOWNLOADER_PRIVATE' && command !== 'fbprivate' ? `\n\n🔒 Untuk video privat: ${prefix}fbprivate` : ''}`)
      }
   },
   limit: 1
}
