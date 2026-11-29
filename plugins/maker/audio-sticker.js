import { unlink } from 'node:fs/promises'
import { isMimeAudio, isMimeGif, isMimeImage, isMimeVideo, isMimeWebP } from '../../lib/functions/common.js'
import { persistToFile, validateStickerMedia } from '../../lib/functions/utilities.js'

const mimeOf = media => media?.msg?.mimetype || media?.mimetype || ''
const isVisual = media => {
   const mime = mimeOf(media)
   return !!media?.download && (isMimeImage(mime) || isMimeVideo(mime) || isMimeGif(mime) || isMimeWebP(mime))
}
const isAudio = media => !!media?.download && isMimeAudio(mimeOf(media))
const isHttpUrl = value => /^https?:\/\/[^\s]+$/i.test(value || '')

export default {
   command: ['audiosticker', 'asticker'],
   hidden: ['stickeraudio', 'stikaudio'],
   category: 'maker',
   async run(m, { sock, text }) {
      const owned = new Set()
      try {
         if (typeof sock.sendStAudioMessage !== 'function')
            return m.reply('❌ Audio sticker is not supported by the installed Baileys fork.')

         const visual = isVisual(m.quoted) ? m.quoted : isVisual(m) ? m : null
         const audio = isAudio(m) ? m : isAudio(m.quoted) ? m.quoted : null
         const audioUrl = !audio && isHttpUrl(text?.trim()) ? text.trim() : ''
         if (!visual || (!audio && !audioUrl))
            return m.reply('💭 Reply an image/GIF/video and include an audio message, or pass an audio URL as the caption.')

         await m.react('🕒')
         const visualBuffer = await visual.download()
         if (!Buffer.isBuffer(visualBuffer) || !visualBuffer.length)
            return m.reply('❌ Failed to download the visual media.')
         const visualPath = await persistToFile(visualBuffer)
         owned.add(visualPath)
         await validateStickerMedia(visualPath, { mimetype: mimeOf(visual) })

         let audioPath
         let audioMime = mimeOf(audio)
         if (audio) {
            const audioBuffer = await audio.download()
            if (!Buffer.isBuffer(audioBuffer) || !audioBuffer.length)
               return m.reply('❌ Failed to download the audio media.')
            audioPath = await persistToFile(audioBuffer)
            owned.add(audioPath)
            audioMime = (await validateStickerMedia(audioPath, { audio: true, mimetype: audioMime })).mime
         }
         else {
            audioPath = await persistToFile(audioUrl)
            owned.add(audioPath)
            audioMime = (await validateStickerMedia(audioPath, { audio: true })).mime
         }

         const payload = {
            image: visualPath,
            audio: audioPath,
            stickerOptions: {
               stickerPackName: global.stickerPackName,
               stickerPackPublisher: global.stickerPackPublisher
            }
         }
         if (audioMime) payload.audioOptions = { mimetype: audioMime }
         await sock.sendStAudioMessage(m.chat, payload, { quoted: m })
      }
      catch (error) {
         console.error(error)
         await m.reply('❌ ' + error.message)
      }
      finally {
         for (const file of owned) await unlink(file).catch(() => {})
      }
   },
   limit: 1
}
