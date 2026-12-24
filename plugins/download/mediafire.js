import { sendDownloaderFile } from '../../lib/functions/downloader.js'
import { mediafire } from '../../lib/scrapers/mediafire.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'mediafire',
   hidden: 'mf',
   category: 'download',
   async run(m, {
      sock,
      isPrefix,
      command,
      args
   }) {
      try {
         if (!args[0])
            return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://www.mediafire.com/file/1fqjqg7e8e2v3ao/YOWA.v8.87_By.SamMods.apk/file/`)
         if (!args[0].includes('mediafire.com'))
            return m.reply('❌ Invalid URL.')
         await m.react('🕒')
         await sendDownloaderFile(m, sock, await mediafire(args[0]), { document: true })
      }
      catch (error) {
         reportError('Plugin download/mediafire', error)
         await m.reply('❌ ' + error.message)
      }
   },
   limit: 1
}
