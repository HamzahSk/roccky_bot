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

// DOCS_BAILEYS.md ("Pesan Album"): an album needs at least two image/video
// items and per-item captions are supported, but no maximum is documented
// there. The album-level `caption` next to `album` is an Android-only field
// the docs say to omit unless deliberately opted in (existing callers omit
// it), so the caption goes on the first item instead. 30 is the conservative
// per-album cap WhatsApp clients have long used for one media send; the
// existing 35-item caps above/in the TikTok plugin therefore split into at
// most two albums instead of risking one oversized album being rejected.
const ALBUM_MAX_ITEMS = 30

const albumChunks = items => {
   const chunks = []
   let start = 0
   while (start < items.length) {
      // Avoid a trailing one-item "album" (below the documented minimum):
      // 31 items become 29 + 2 rather than 30 + 1.
      const size = items.length - start === ALBUM_MAX_ITEMS + 1 ? ALBUM_MAX_ITEMS - 1 : Math.min(ALBUM_MAX_ITEMS, items.length - start)
      chunks.push({ start, items: items.slice(start, start + size) })
      start += size
   }
   return chunks
}

// Send image/video items as WhatsApp album message(s): one album up to
// ALBUM_MAX_ITEMS, split into several albums beyond that, and a single item
// through the caller's ordinary sendOne(item, index, caption). `source` is
// whatever the caller already validated (a local file path for the TikTok
// plugin, a provider URL for sendDownloaderMedia) and is handed to Baileys
// as { url: source }, matching the existing album callers. If an album send
// fails, that chunk falls back to sending its items one by one; a fallback
// failure propagates instead of claiming success. Temp-file cleanup stays
// with the caller, which owns the sources. Returns the last sent message.
export const sendAlbumMedia = async (m, sock, items, { caption = '', numbered = false, sendOne } = {}) => {
   if (!Array.isArray(items) || !items.length) throw new Error('Tidak ada media untuk dikirim sebagai album.')
   if (typeof sendOne !== 'function') throw new TypeError('sendAlbumMedia memerlukan sendOne untuk kiriman tunggal/fallback.')
   if (items.length === 1) return sendOne(items[0], 0, caption)
   const chunks = albumChunks(items)
   let sent
   for (const chunk of chunks) {
      try {
         sent = await sock.sendMessage(m.chat, {
            album: chunk.items.map((item, index) => {
               const itemCaption = chunk.start + index === 0 ? caption : index === 0 ? `${chunk.start + 1}-${chunk.start + chunk.items.length}/${items.length}` : ''
               return {
                  [item.type]: { url: item.source },
                  ...(item.mimetype ? { mimetype: item.mimetype } : {}),
                  ...(itemCaption ? { caption: itemCaption } : {})
               }
            })
         }, { quoted: m })
      } catch (error) {
         reportError('Album delivery', error)
         for (const [index, item] of chunk.items.entries()) {
            const globalIndex = chunk.start + index
            sent = await sendOne(item, globalIndex, globalIndex === 0 ? caption : numbered ? `${globalIndex + 1}/${items.length}` : '')
         }
      }
   }
   return sent
}

export const sendDownloaderMedia = async (m, sock, Func, data, { audio = false, ptt = false, all = false, caption = '' } = {}) => {
   const items = safeItems(data)
   if (!items.length) throw new Error('Provider tidak mengembalikan media yang dapat dikirim.')
   const selected = audio || ptt ? [items.find(item => item.type === 'audio') || items[0]] : all ? items.filter(item => item.type !== 'audio' || !items.some(value => value.type !== 'audio')) : [items[0]]
   if (selected.length > 1 && selected.every(item => item.type === 'image' || item.type === 'video')) {
      return sendAlbumMedia(m, sock, selected.map(item => ({ type: item.type, source: item.url, mimetype: MIME[extension(item)] })), {
         caption: data.title || caption || '',
         sendOne: (item, index, itemCaption) => {
            const original = selected[index], ext = extension(original)
            return sock.sendMedia(m.chat, original.url, itemCaption, m, { type: original.type, mimetype: MIME[ext], fileName: downloaderFilename(original.filename || data.title || caption || 'download', ext), toStream: true })
         }
      })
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
