// lib/album-cache.js — cache metadata anak album WhatsApp.
//
// Pesan album adalah container `albumMessage` (expectedImageCount /
// expectedVideoCount) tanpa directPath; foto/video anaknya datang sebagai
// pesan imageMessage/videoMessage terpisah yang terasosiasi ke parent
// lewat messageContextInfo.messageAssociation { associationType:
// MEDIA_ALBUM (1), parentMessageKey } (WAProto fork baileys; anak juga
// bisa terbungkus associatedChildMessage, yang dilepas
// normalizeMessageContent di serialize). Meng-quote album karena itu
// tidak memberi media yang bisa diunduh — anak-anaknya harus diingat
// saat pesan masuk agar quote album + `add` bisa mengambilnya.
//
// Cache hanya menyimpan metadata pesan anak (type/mimetype/content
// berisi directPath+mediaKey + fungsi download), bukan buffer media.
// Terbatas: maks album, maks anak per album, dan TTL, agar tidak bocor
// memori di panel kecil. Album yang dikirim sebelum bot online (atau
// sudah lewat TTL) tidak ada di cache dan memang tidak bisa diambil.

export const ALBUM_CACHE_MAX_ALBUMS = 50
export const ALBUM_CACHE_MAX_CHILDREN = 35
export const ALBUM_CACHE_TTL_MS = 60 * 60 * 1000

const isAlbumAssociationType = value =>
   value == null || value === 1 || value === 'MEDIA_ALBUM'

// Cari messageAssociation MEDIA_ALBUM di semua posisi yang masuk akal:
// messageContextInfo di level Message, di dalam pembungkus
// associatedChildMessage (FutureProofMessage), di pesan hasil unwrap,
// atau contextInfo di dalam content media itu sendiri. Bentuk persis
// dari client asli belum terverifikasi live, jadi pembacaan dibuat
// defensif tanpa menebak field di luar proto.
export const extractAlbumParentId = (rawMessage, innerContent) => {
   const contexts = []
   const visit = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 4) return
      if (node.messageContextInfo) contexts.push(node.messageContextInfo)
      if (node.contextInfo) contexts.push(node.contextInfo)
      for (const key of ['associatedChildMessage', 'ephemeralMessage',
         'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension',
         'documentWithCaptionMessage']) {
         if (node[key]) visit(node[key], depth + 1)
         if (node[key]?.message) visit(node[key].message, depth + 1)
      }
   }
   visit(rawMessage, 0)
   if (innerContent && typeof innerContent === 'object') {
      if (innerContent.contextInfo) contexts.push(innerContent.contextInfo)
      if (innerContent.messageContextInfo) contexts.push(innerContent.messageContextInfo)
   }
   for (const context of contexts) {
      const association = context?.messageAssociation
      const parentId = association?.parentMessageKey?.id
      if (typeof parentId === 'string' && parentId &&
         isAlbumAssociationType(association.associationType))
         return parentId
   }
   return null
}

// Quoted adalah container album (bukan media tunggal): type
// albumMessage atau membawa expected*Count khas AlbumMessage.
export const isAlbumQuoted = quoted => Boolean(quoted) && (
   quoted.type === 'albumMessage' ||
   quoted.expectedImageCount != null ||
   quoted.expectedVideoCount != null
)

export const createAlbumCache = ({
   now = Date.now,
   maxAlbums = ALBUM_CACHE_MAX_ALBUMS,
   maxChildren = ALBUM_CACHE_MAX_CHILDREN,
   ttlMs = ALBUM_CACHE_TTL_MS
} = {}) => {
   // key `${chat}:${parentId}` -> { chat, parentId, children: Map, updatedAt }
   const albums = new Map()

   const prune = () => {
      const cutoff = now() - ttlMs
      for (const [key, album] of albums)
         if (album.updatedAt < cutoff) albums.delete(key)
   }

   const record = ({ chat, parentId, childId, source } = {}) => {
      if (typeof chat !== 'string' || !chat) return false
      if (typeof parentId !== 'string' || !parentId) return false
      if (typeof childId !== 'string' || !childId) return false
      if (!source || typeof source.download !== 'function') return false
      prune()
      const key = `${chat}:${parentId}`
      let album = albums.get(key)
      if (!album) {
         album = { chat, parentId, children: new Map(), updatedAt: now() }
         albums.set(key, album)
      } else {
         // Refresh urutan LRU: album yang baru disentuh bertahan.
         albums.delete(key)
         albums.set(key, album)
      }
      if (!album.children.has(childId) && album.children.size >= maxChildren)
         return false
      album.children.set(childId, source)
      album.updatedAt = now()
      while (albums.size > maxAlbums)
         albums.delete(albums.keys().next().value)
      return true
   }

   const get = (chat, parentId) => {
      if (typeof parentId !== 'string' || !parentId) return null
      prune()
      let album = typeof chat === 'string' && chat
         ? albums.get(`${chat}:${parentId}`) : null
      if (!album) {
         // ID pesan unik; chat quoted bisa beda bentuk JID (LID/PN) dari
         // chat anak saat diterima, jadi cocokkan parentId saja.
         for (const candidate of albums.values())
            if (candidate.parentId === parentId) { album = candidate; break }
      }
      if (!album || !album.children.size) return null
      return [...album.children.values()]
   }

   return {
      record,
      get,
      clear: () => albums.clear(),
      get size() { prune(); return albums.size }
   }
}

// Singleton proses: serialize mencatat anak album ke sini, plugin
// render membacanya saat quote album + `add`.
export const albumCache = createAlbumCache()
