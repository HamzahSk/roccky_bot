import { readFile, unlink } from 'node:fs/promises'
import sharp from 'sharp'
import { LRUCache } from 'lru-cache'
import { generateWAMessageFromContent, prepareWAMessageMedia, proto } from 'baileys'
import { isMimeAudio, isMimeImage, isMimeVideo } from '../../lib/functions/common.js'
import { positiveInt, reportError } from '../../lib/runtime.js'

// Audio/VN messages cannot carry a command caption. Keep converted parts so a
// text command quoting each attachment can assemble one sticker across replies.
const drafts = new WeakMap()
const draftsFor = sock => {
   if (!drafts.has(sock)) drafts.set(sock, new LRUCache({
      max: 200, maxSize: 16 * 1024 * 1024, ttl: 10 * 60 * 1000,
      sizeCalculation: draft => (draft.sticker?.length || 0) + (draft.track?.length || 0)
   }))
   return drafts.get(sock)
}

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
   onDisconnect(sock) { drafts.delete(sock) },
   async run(m, { sock, text, Func }) {
      const owned = new Set()
      try {
         const cache = draftsFor(sock)
         const draftKey = JSON.stringify([m.chat, m.senderLid || m.sender])
         if (['reset', 'clear'].includes(text?.trim().toLowerCase())) {
            cache.delete(draftKey)
            return m.reply('Audio sticker draft cleared.')
         }
         const visual = isVisual(m.quoted) ? m.quoted : isVisual(m) ? m : null
         const audio = isAudio(m) ? m : isAudio(m.quoted) ? m.quoted : null
         const audioUrl = !audio && isHttpUrl(text?.trim()) ? text.trim() : ''
         const useVideoAudio = visual && isMimeVideo(mimeOf(visual)) && !audio && !audioUrl
         if (!visual && !audio)
            return m.reply('💭 Reply to a video with sound, or reply to an image/sticker and then an audio/VN with this command. You can also reply to visual media with an audio URL. Use reset to clear a draft (expires after 10 minutes).')

         await m.react('🕒')
         const draft = { ...cache.get(draftKey) }
         let visualPath
         if (visual) {
            const visualBuffer = await visual.download()
            if (!Buffer.isBuffer(visualBuffer) || !visualBuffer.length)
               return m.reply('❌ Failed to download the visual media.')
            visualPath = await Func.persistToFile(visualBuffer)
            owned.add(visualPath)
            await Func.validateStickerMedia(visualPath, { mimetype: mimeOf(visual) })
            draft.sticker = await Func.createSticker(visualPath)
         }

         if (audio || audioUrl || useVideoAudio) {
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

            // Reuse the bounded project converter and validate its output too.
            const opusPath = await Func.toPTT(audioPath)
            owned.add(opusPath)
            const { duration } = await Func.validateStickerMedia(opusPath, { audio: true })
            draft.track = await readFile(opusPath)
            draft.seconds = Math.ceil(duration)
         }

         if (!draft.sticker || !draft.track) {
            cache.set(draftKey, draft)
            return m.reply(`Saved ${draft.sticker ? 'sticker' : 'audio'} for 10 minutes. Reply to ${draft.sticker ? 'an audio/VN' : 'an image/sticker'} with this command to combine them.`)
         }
         const { sticker, track, seconds } = draft
         const metadata = await sharp(sticker, { animated: true }).metadata()

         // The reference uses an unknown field for its proto runtime. Pinned
         // Baileys 1.4.7 natively encodes StickerMessage.audioMessage (field 26)
         // and ignores $unknowns. Upload each attachment with its own media keys.
         const options = { upload: sock.waUploadToServer, mediaUploadTimeoutMs: positiveInt(global.requestTimeout, 30000) }
         const { stickerMessage } = await prepareWAMessageMedia({
            sticker, mimetype: 'image/webp', width: metadata.width,
            height: metadata.pageHeight || metadata.height,
            isAnimated: (metadata.pages || 1) > 1
         }, options)
         const { audioMessage } = await prepareWAMessageMedia({
            audio: track, mimetype: 'audio/ogg; codecs=opus',
            ptt: true, seconds
         }, options)
         const content = proto.Message.StickerMessage.create({ ...stickerMessage, audioMessage })
         const quoted = m.message ? m : { key: m.key, message: { [m.type]: m.msg } }
         const message = generateWAMessageFromContent(m.chat, { stickerMessage: content }, { quoted, userJid: sock.user.id })
         await sock.relayMessage(m.chat, message.message, { messageId: message.key.id })
         cache.delete(draftKey)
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
