import { faa } from '../../lib/request.js'
import { uguu } from '../../lib/scrapers/uploader.js'
import { upscaleImage } from '../../lib/scrapers/iloveimg.js'
import { isMimeImage, isMimeVideo } from '../../lib/functions/common.js'

export default {
   command: 'hd',
   hidden: 'enhance',
   category: 'tools',
   async run(m, {
      sock,
      isPremium,
      args
   }) {
      try {
         const q = m.quoted?.url ? m.quoted : m
         const mimetype = (q.msg || q).mimetype
         const isVideo = isMimeVideo(mimetype)
         if (!isMimeImage(mimetype) && !isVideo)
            return m.reply('💭 Kirim atau balas gambar dengan perintah .hd [2|4].')

         const scale = Number(args?.[0] || 2)
         if (!isVideo && ![2, 4].includes(scale))
            return m.reply('💭 Skala HD hanya mendukung 2x atau 4x. Contoh: .hd 4')
         if (isVideo && !isPremium)
            return m.reply('⚠️ Fitur HD video hanya tersedia untuk pengguna premium.')

         await m.react('🕒')
         const image = await q.download()
         if (isVideo) {
            // Pertahankan fitur HD video yang sudah ada; iLoveIMG dipakai untuk gambar.
            const upload = await uguu(image)
            const data = await faa('hdvid', { url: upload })
            return sock.sendMedia(m.chat, data.result?.download_url || data, '', m)
         }

         const result = await upscaleImage(image, scale)
         return sock.sendMedia(m.chat, result.buffer, `✅ Gambar berhasil ditingkatkan ke HD ${result.scale}x.`, m)
      }
      catch (error) {
         console.error(error)
         return m.reply('❌ Gagal memproses gambar HD: ' + error.message)
      }
   },
   limit: 1
}
