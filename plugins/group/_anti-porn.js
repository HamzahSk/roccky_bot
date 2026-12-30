import { isMimeImage, isMimeVideo, isMimeWebP } from '../../lib/functions/common.js'
import { unlink } from 'node:fs/promises'
import { persistToFile, resizeImage } from '../../lib/functions/utilities.js'

import SightEngine from '../../lib/components/sight-engine.js'

import { handleWarning } from './_anti-link.js'

export default {
   async run(m, {
      sock,
      group,
      isPartner,
      isAdmin
   }) {
      if (
         !group.antiPorn ||
         isPartner ||
         isAdmin ||
         !m.msg?.mimetype ||
         !apiUser ||
         !apiSecret
      ) return
      const isImage = isMimeImage(m.msg.mimetype)
      const isVideo = isMimeVideo(m.msg.mimetype) && m.msg.seconds < 60
      if (!isImage && !isVideo) return
      let buffer = await m.download()
      if (!Buffer.isBuffer(buffer)) return
      if (isMimeWebP(m.msg.mimetype))
         buffer = await resizeImage(buffer)
      const filePath = await persistToFile(buffer)
      try {
         const isPorn = isImage ?
            await SightEngine.detectImage(filePath) :
            await SightEngine.detectVideo(filePath)
         if (isPorn) {
            return await handleWarning(m, {
               sock,
               group,
               participant: group.participants?.[m.sender],
               kind: 'porn',
               note: `3 warnings and you’ll be removed. No more nsfw content.`,
               max: 3
            })
         }
      } finally {
         // The persisted copy of group media must not linger on disk.
         await unlink(filePath).catch(() => {})
      }
   },
   group: true,
   botAdmin: true
}