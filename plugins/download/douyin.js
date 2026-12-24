import { isJidNewsletter } from 'baileys'

import { sendDownloaderMedia } from '../../lib/functions/downloader.js'
import { douyin } from '../../lib/scrapers/douyin.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: ['douyin', 'doump3', 'douvn'],
   category: 'download',
   async run(m, {
      sock,
      isPrefix,
      command,
      args,
      Func
   }) {
      try {
         if (!args[0])
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://v.douyin.com/if894Bb/`)
         if (!args[0].includes('douyin.com'))
            return m.reply('❌ Invalid URL.')
         await m.react('🕒')
         const data = await douyin(args[0]), isVideo = data.media[0].type === 'video'
         const isNeedAudio = command === 'doump3' || command === 'douvn'
         if (isNeedAudio && !isVideo)
            return m.reply('❌ Postingan ini hanya berisi foto, tidak ada audio yang bisa diambil.')
         await sendDownloaderMedia(m, sock, Func, data, {
            all: !isNeedAudio,
            audio: command === 'doump3',
            ptt: command === 'douvn' || (isVideo && isJidNewsletter(m.chat))
         })
      }
      catch (error) {
         reportError('Plugin download/douyin', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}
