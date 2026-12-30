import { isMimeImage, isMimeVideo, isMimeWebP } from '../../lib/functions/common.js'

export default {
   async run(m, {
      sock,
      user,
      group,
      isPartner
   }) {
      if (!group.autoSticker || !m.msg?.mimetype) return
      const mimetype = m.msg?.mimetype
      if (
         user.limit > 0 &&
         !isMimeWebP(mimetype) &&
         (
            isMimeImage(mimetype) ||
            isMimeVideo(mimetype)
         )
      ) {
         const buffer = await m.download()
         if (!Buffer.isBuffer(buffer)) return
         if (!isPartner)
            --user.limit
         await sock.sendMedia(m.chat, buffer, '', m, {
            sticker: true
         })
         return true // media dikonsumsi auto-sticker; agent diam
      }
   },
   group: true
}