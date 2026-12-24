import { catbox, uguu, quax } from '../../lib/scrapers/uploader.js'
import { frame } from '../../lib/functions/utilities.js'
import { reportError } from '../../lib/runtime.js'

const isHttpUrl = value => {
   if (typeof value !== 'string') return false
   try { return ['http:', 'https:'].includes(new URL(value.trim()).protocol) }
   catch { return false }
}

export default {
   command: 'tourl',
   category: 'tools',
   async run (m, {
      sock,
      command,
      Scrap
   }) {
      try {
         const q = m.quoted?.url ? m.quoted : m
         const mimetype = (q.msg || q).mimetype
         if (!mimetype)
            return m.reply('💭 Reply media to upload.')
         await m.react('🕒')
         const buffer = await q.download()
         if (!Buffer.isBuffer(buffer) || !buffer.length)
            return m.reply('❌ Failed to download the media.')
         // Scrap carries the same uploader exports in production; preferring
         // it mirrors _auto-download and lets tests inject uploaders.
         const uploaders = [
            Scrap?.catbox || catbox,
            Scrap?.uguu || uguu,
            Scrap?.quax || quax
         ]
         const response = await Promise.allSettled(
            uploaders.map(upload => upload(buffer))
         )
         const urls = []
         for (const res of response) {
            if (res.status === 'fulfilled' && isHttpUrl(res.value))
               urls.push(res.value.trim())
            else if (res.status === 'rejected')
               reportError('tools tourl upload', res.reason)
         }
         if (!urls.length) {
            await m.react('❌')
            return m.reply('❌ Upload gagal ke semua host (catbox, uguu, quax). Coba lagi nanti.')
         }
         const print = frame('TO URL', urls, '💾')
         await m.reply(print)
      }
      catch (error) {
         reportError('tools tourl', error)
         await m.reply('❌ ' + (error?.message || 'Upload failed.'))
      }
   },
   limit: 1
}
