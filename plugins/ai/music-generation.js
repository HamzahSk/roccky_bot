import { isJidNewsletter } from 'baileys'

import { zenzxz } from '../../lib/request.js'
import { fetchAsBuffer } from '../../lib/functions/utilities.js'
import { reportError } from '../../lib/runtime.js'

const isHttpUrl = value => {
   if (typeof value !== 'string') return false
   try { return ['http:', 'https:'].includes(new URL(value.trim()).protocol) }
   catch { return false }
}

export default {
   command: 'suno',
   category: 'ai',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         const [lyrics = '', title = '', tags = 'Acoustic', instrumental = 'no'] = (text || '').split('|')
         if (!text || !title || !lyrics)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} [Verse]\nI watch you from a quiet place\nEvery smile I try to trace\n\n[Chorus]\nBrother, you’re my only light\nToo close, but never in sight | Close to You | Acoustic`)
         await m.react('🕒')
         const data = await zenzxz('ai/songgenlyrics', undefined, {
            method: 'POST',
            headers: {
               'Content-Type': 'application/json'
            },
            body: JSON.stringify({
               title,
               lyrics,
               tags,
               instrumental: instrumental === 'yes'
            })
         })
         // A success flag with an empty/malformed result list used to end
         // silently after the 🕒 reaction; only entries with a real audio
         // URL count as a generated song.
         const results = data?.status && Array.isArray(data.result)
            ? data.result.filter(result => isHttpUrl(result?.audio_url))
            : []
         if (!results.length)
            return m.reply('❌ Failed to get data.')
         for (const result of results) {
            // The thumbnail is decoration: a provider image_url is only
            // fetched as an http(s) URL (never as a local path), and a
            // thumbnail failure must not lose the generated song.
            let thumbnail
            try {
               thumbnail = await fetchAsBuffer(isHttpUrl(result.image_url) ? result.image_url.trim() : globalThis.botThumbnail)
            } catch (error) {
               reportError('ai music-generation thumbnail', error)
            }
            await sock.sendMedia(m.chat, result.audio_url.trim(), '', m, {
               audio: true,
               ptt: isJidNewsletter(m.chat),
               mimetype: 'audio/mpeg',
               fileName: title + '.mp3',
               externalAdReply: {
                  title,
                  body: '🎵 A song created by ' + m.pushName,
                  thumbnail: Buffer.isBuffer(thumbnail) && thumbnail.length ? thumbnail : undefined,
                  largeThumbnail: true
               }
            })
         }
      }
      catch (error) {
         reportError('ai music-generation', error)
         await m.reply('❌ ' + (error?.message || 'Failed to get data.'))
      }
   },
   limit: 1
}
