import { nekolabs } from '../../lib/request.js'
import { resizeImage } from '../../lib/functions/utilities.js'
import { reportError } from '../../lib/runtime.js'

const isHttpUrl = value => {
   if (typeof value !== 'string') return false
   try { return ['http:', 'https:'].includes(new URL(value.trim()).protocol) }
   catch { return false }
}

export default {
   command: ['animagine', 'cartoony', 'dreamshaper', 'newreality'],
   category: 'ai',
   async run(m, {
      sock,
      isPrefix,
      command,
      text
   }) {
      try {
         if (!text)
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} cat eat banana`)
         await m.react('🕒')
         const path = command === 'animagine' ?
            'animagine/xl-3.1' :
            command === 'cartoony' ?
               'cartoony-anime' :
               command === 'dreamshaper' ?
                  'dreamshaper-xl' :
                  command
         const data = await nekolabs('image.gen/' + path, {
            prompt: text,
            ratio: '16:9'
         })
         // A success flag alone is not a result: require an actual image
         // source. A provider-supplied string is only fetched when it is an
         // http(s) URL, never treated as a local file path by resizeImage.
         const result = data?.result
         if (!data?.success || !(isHttpUrl(result) || (Buffer.isBuffer(result) && result.length)))
            return m.reply('❌ Failed to get data.')
         const buffer = await resizeImage(
            isHttpUrl(result) ? result.trim() : result,
            720, null
         )
         if (!Buffer.isBuffer(buffer) || !buffer.length)
            return m.reply('❌ Failed to get data.')
         await sock.sendMedia(m.chat, buffer, '', m)
      }
      catch (error) {
         reportError('ai image-generation', error)
         await m.reply('❌ ' + (error?.message || 'Failed to get data.'))
      }
   },
   limit: 1
}
