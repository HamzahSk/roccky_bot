import { unlink } from 'node:fs/promises'
import { downloadLimit } from '../http.js'
import { reportError } from '../runtime.js'
import { downloaderFilename, downloaderUrl } from '../scrapers/downloader.js'

const MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }
const extension = item => String(item?.format || item?.ext || item?.url?.match(/\.([a-z0-9]{2,5})(?:\?|$)/i)?.[1] || (item?.type === 'image' ? 'jpg' : item?.type === 'audio' ? 'mp3' : 'mp4')).toLowerCase()
const safeItems = data => (Array.isArray(data?.media) ? data.media : []).flatMap(item => {
   if (!item || typeof item.url !== 'string' || !['video', 'image', 'audio'].includes(item.type)) return []
   try { return [{ ...item, url: downloaderUrl(item.url, undefined, { httpsOnly: false }) }] } catch { return [] }
}).slice(0, 35)

export const sendDownloaderMedia = async (m, sock, Func, data, { audio = false, ptt = false, all = false, caption = '' } = {}) => {
   const items = safeItems(data)
   if (!items.length) throw new Error('Provider tidak mengembalikan media yang dapat dikirim.')
   const selected = audio || ptt ? [items.find(item => item.type === 'audio') || items[0]] : all ? items.filter(item => item.type !== 'audio' || !items.some(value => value.type !== 'audio')) : [items[0]]
   if (selected.length > 1 && selected.every(item => item.type === 'image' || item.type === 'video')) {
      return sock.sendMessage(m.chat, { album: selected.map(item => ({ [item.type]: { url: item.url } })) }, { quoted: m })
   }
   const item = selected[0], ext = extension(item), title = data.title || caption || 'download'
   if (audio || ptt) return sock.sendMedia(m.chat, item.url, '', m, { audio: !ptt, ptt })
   if (item.type === 'audio' && ext !== 'mp3') {
      const source = Func?.persistToFile ? await Func.persistToFile(item.url, { maxBytes: downloadLimit() }) : item.url
      try { return await sock.sendMessage(m.chat, { document: { url: source }, mimetype: MIME[ext] || 'application/octet-stream', fileName: downloaderFilename(item.filename || title, ext), caption: title }, { quoted: m }) }
      finally { if (source !== item.url) await unlink(source).catch(error => reportError('Downloader cleanup', error)) }
   }
   if (item.type === 'image' && Func?.resizeImage) {
      try { return await sock.sendMedia(m.chat, await Func.resizeImage(item.url, 720), '', m) }
      catch (error) { reportError('Downloader image resize', error) }
   }
   return sock.sendMedia(m.chat, item.url, title, m, { type: item.type === 'audio' ? 'audio' : item.type, mimetype: MIME[ext], fileName: downloaderFilename(item.filename || title, ext), ...(item.type === 'audio' ? { audio: true } : { toStream: true }) })
}

// One file from a file host (Google Drive, MediaFire). The limit is checked before downloading.
export const sendDownloaderFile = async (m, sock, file, content = {}) => {
   const limit = downloadLimit(), megabytes = bytes => `${(bytes / 1024 ** 2).toFixed(1)} MB`
   if (file.size > limit) return m.reply(`❌ ${file.name} (${megabytes(file.size)}) melebihi batas kirim bot (${megabytes(limit)}). Unduh langsung:\n${file.downloadUrl}`)
   return sock.sendMedia(m.chat, file.downloadUrl, content.document ? '' : file.name, m, { ...content, fileName: file.name, ...(file.mimetype && file.mimetype !== 'application/octet-stream' ? { mimetype: file.mimetype } : {}) })
}
