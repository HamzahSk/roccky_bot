import { randomHex } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

const isHttpUrl = value => {
   if (typeof value !== 'string') return false
   try { return ['http:', 'https:'].includes(new URL(value.trim()).protocol) }
   catch { return false }
}

export default {
   command: 'sfileupl',
   category: 'tools',
   async run(m, {
      sock,
      command,
      text,
      func,
      scrap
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
         const desc = text || 'ROCCKYREC'

         // Generate nama file dari timestamp dan mimetype
         const ext = (mimetype.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '') || 'bin'
         const filename = q.fileName || `upload_${randomHex().replace('#', '')}.${ext}`

         // Upload ke SfileMobi (via namespace scrap)
         const result = await scrap.SfileMobi.upload(filename, buffer, desc)

         // Only a real share URL confirms a finished upload. The scraper
         // also reports status:'success' with chunk_received when the
         // server merely accepted the chunk, so that case must be checked
         // before any success claim and reported as unconfirmed.
         if (result?.status === 'success' && isHttpUrl(result.share_url)) {
            await m.react('✅')
            const print = func?.frame
               ? func.frame('TO URL (Sfile.co)', [result.share_url.trim()], '💾')
               : result.share_url.trim()
            await m.reply(print)
         } else if (result?.chunk_received) {
            await m.react('⚠️')
            await m.reply('⚠️ File terkirim ke server (chunk received), tetapi belum ada tautan berbagi, jadi upload belum terkonfirmasi selesai. Periksa akun Sfile kamu atau coba lagi nanti.')
         } else if (result?.status === 'success') {
            await m.react('⚠️')
            await m.reply('⚠️ Server tidak mengembalikan tautan berbagi, jadi upload belum terkonfirmasi selesai. Periksa akun Sfile kamu atau coba lagi nanti.')
         } else {
            await m.react('❌')
            let errorMsg = result?.message || 'Upload failed'
            if (result?.reason === 'duplicate_hash') {
               errorMsg = 'File already exists on your account'
            } else if (result?.reason === 'daily_limit_reached') {
               errorMsg = 'Daily upload limit reached'
            }
            await m.reply('❌ ' + errorMsg)
         }
      }
      catch (error) {
         reportError('tools sfile-upl', error)
         await m.react('❌')
         await m.reply('❌ ' + (error?.message || 'Upload failed.'))
      }
   },
   limit: 1
}
