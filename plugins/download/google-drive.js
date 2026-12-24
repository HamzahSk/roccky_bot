import { sendDownloaderFile } from '../../lib/functions/downloader.js'
import { googleDrive } from '../../lib/scrapers/google-drive.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'gdrive',
   category: 'download',
   async run(m, {
      sock,
      isPrefix,
      command,
      args
   }) {
      try {
         if (!args[0])
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://drive.google.com/file/d/1YTD7Ymux9puFNqu__5WPlYdFZHcGI3Wz/view?usp=drivesdk/`)
         if (!args[0].includes('drive.google'))
            return m.reply('❌ Invalid URL.')
         await m.react('🕒')
         await sendDownloaderFile(m, sock, await googleDrive(args[0]))
      }
      catch (error) {
         reportError('Plugin download/google-drive', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}
