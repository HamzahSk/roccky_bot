import { unlink } from 'node:fs/promises'
import sharp from 'sharp'
import { generateWAMessageFromContent, prepareWAMessageMedia } from 'baileys'
import { isMimeAudio, isMimeImage, isMimeVideo } from '../../lib/functions/common.js'
import { reportError } from '../../lib/runtime.js'

const mimeOf = media => media?.msg?.mimetype || media?.mimetype || ''
const isVisual = media => typeof media?.download === 'function' && (isMimeImage(mimeOf(media)) || isMimeVideo(mimeOf(media)))
const isAudio = media => typeof media?.download === 'function' && isMimeAudio(mimeOf(media))
const isHttpUrl = value => {
   try {
      const url = new URL(value)
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
   }
   catch { return false }
}

export default {
   command: ['audiosticker', 'asticker'],
   hidden: ['stickeraudio', 'stikaudio'],
   category: 'maker',
   async run(m, { sock, text, Func }) {
      const owned = new Set()
      try {
         const visual = isVisual(m.quoted) ? m.quoted : isVisual(m) ? m : null
         const audio = isAudio(m) ? m : isAudio(m.quoted) ? m.quoted : null
         const audioUrl = !audio && isHttpUrl(text?.trim()) ? text.trim() : ''
         const useVideoAudio = visual && isMimeVideo(mimeOf(visual)) && !audio && !audioUrl
         if (!visual || (!audio && !audioUrl && !useVideoAudio))
            return m.reply('💭 Reply to a video with sound, or send audio while replying to an image/sticker. You can also reply to visual media with an audio URL.')

         await m.react('🕒')
         const visualBuffer = await visual.download()
         if (!Buffer.isBuffer(visualBuffer) || !visualBuffer.length)
            return m.reply('❌ Failed to download the visual media.')
         const visualPath = await Func.persistToFile(visualBuffer)
         owned.add(visualPath)
         await Func.validateStickerMedia(visualPath, { mimetype: mimeOf(visual) })

         let audioPath = visualPath
         if (!useVideoAudio) {
            const source = audio ? await audio.download() : audioUrl
            if (audio && (!Buffer.isBuffer(source) || !source.length))
               return m.reply('❌ Failed to download the audio media.')
            audioPath = await Func.persistToFile(source)
            owned.add(audioPath)
            await Func.validateStickerMedia(audioPath, { audio: true })
         }
         const probe = await Func.probeMedia(audioPath)
         if (!probe.streams?.some(stream => stream.codec_type === 'audio'))
            return m.reply('❌ This media has no audio track.')

         // Use the bounded project converters, including their duration/size limits.
         const sticker = await Func.createSticker(visualPath)
         const opusPath = await Func.toPTT(audioPath)
         owned.add(opusPath)
         const { duration } = await Func.validateStickerMedia(opusPath, { audio: true })
         const metadata = await sharp(sticker, { animated: true }).metadata()

         // Baileys 1.4.7 has the native field but no sendStAudioMessage helper.
         // Upload each attachment with its own media keys; audio stays inside the sticker.
         const options = { upload: sock.waUploadToServer }
         const { stickerMessage } = await prepareWAMessageMedia({
            sticker, mimetype: 'image/webp', width: metadata.width,
            height: metadata.pageHeight || metadata.height,
            isAnimated: (metadata.pages || 1) > 1
         }, options)
         const { audioMessage } = await prepareWAMessageMedia({
            audio: { url: opusPath }, mimetype: 'audio/ogg; codecs=opus',
            ptt: true, seconds: Math.ceil(duration)
         }, options)
         stickerMessage.audioMessage = audioMessage
         const quoted = m.message ? m : { key: m.key, message: { [m.type]: m.msg } }
         const message = generateWAMessageFromContent(m.chat, { stickerMessage }, { quoted, userJid: sock.user.id })
         await sock.relayMessage(m.chat, message.message, { messageId: message.key.id })
         await m.react('✅')
      }
      catch (error) {
         reportError('Audio sticker', error)
         const detail = ['STICKER_INPUT_LIMIT', 'STICKER_OUTPUT_LIMIT', 'STICKER_DURATION_LIMIT'].includes(error?.code)
            ? error.message : 'Could not create the audio sticker. Use a valid short image/video and audio file; FFmpeg and ffprobe are required.'
         await m.reply(`❌ ${detail}`)
      }
      finally {
         for (const file of owned) await unlink(file).catch(error => reportError('Audio sticker cleanup', error))
      }
   },
   limit: 1
}
