import { isMimeImage, isMimeVideo, isMimeWebP } from '../../lib/functions/common.js'
import { messageOwnedByFeatureSession } from '../../lib/feature-sessions.js'

export default {
   async run(m, {
      sock,
      db,
      user,
      group,
      setting,
      body,
      isPartner
   }) {
      if (!group.autoSticker || !m.msg?.mimetype) return
      // Foto/media sesi render collecting bukan stiker: passive ini
      // termuat sebelum maker, jadi mengalah ke pemilik sesi.
      if (messageOwnedByFeatureSession({ m, user, group, setting, db, body: body ?? m.body })) return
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