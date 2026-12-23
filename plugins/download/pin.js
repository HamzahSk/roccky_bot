import { resolveSocialDownload } from '../../lib/scrapers/downloader.js'
import { sendDownloaderMedia } from '../../lib/functions/downloader.js'
import { ytDownloaderHub } from '../../lib/scrapers/ytdownloaderhub.js'
import { DownloaderError, downloaderUrls } from '../../lib/scrapers/downloader-utils.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'pin',
   category: 'download',
   async run(m, {
      sock, Func, Scrap, isPrefix, command, args
   }) {
      try {
         const url = downloaderUrls(args?.[0])[0] || downloaderUrls(m.quoted?.body)[0] || downloaderUrls(m.quoted?.text)[0] || args?.[0]
         if (!url) return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://pin.it/5fXaAWE/`)
         if (ytDownloaderHub.detect(url) !== 'pinterest') return m.reply('❌ Invalid URL.')
         await m.react('🕒')
         const data = await (Scrap?.resolveSocialDownload || resolveSocialDownload)(url)
         return (Func?.sendDownloaderMedia || sendDownloaderMedia)(m, sock, Func, data, { last: true })
      }
      catch (error) {
         if (!(error instanceof DownloaderError)) reportError('Pinterest downloader', error)
         await m.reply('❌ ' + (error instanceof DownloaderError ? error.message : 'Failed to download Pinterest media.'))
      }
   },
   limit: 1
}