import { isURL } from '../../lib/functions/common.js'
import { resolveSocialDownload } from '../../lib/scrapers/downloader.js'
import { sendDownloaderMedia } from '../../lib/functions/downloader.js'
import { DownloaderError, downloaderUrls } from '../../lib/scrapers/downloader-utils.js'
import { ytDownloaderHub } from '../../lib/scrapers/ytdownloaderhub.js'
import { reportError } from '../../lib/runtime.js'

export default {
   command: 'instagram',
   hidden: 'ig',
   category: 'download',
   async run(m, {
      sock, Func, Scrap, isPrefix, command, args
   }) {
      try {
         const url = downloaderUrls(args?.[0])[0] || downloaderUrls(m.quoted?.body)[0] || downloaderUrls(m.quoted?.text)[0] || args?.[0]
         if (!url) return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://www.instagram.com/p/CK0tLXyAzEI/`)
         if (!isURL(url) || ytDownloaderHub.detect(url) !== 'instagram') return m.reply('❌ Invalid URL.')
         await m.react('🕒')
         const data = await (Scrap?.resolveSocialDownload || resolveSocialDownload)(url)
         return (Func?.sendDownloaderMedia || sendDownloaderMedia)(m, sock, Func, data, { all: true })
      }
      catch (error) {
         if (!(error instanceof DownloaderError)) reportError('Instagram downloader', error)
         await m.reply('❌ ' + (error instanceof DownloaderError ? error.message : 'Failed to download Instagram media.'))
      }
   },
   limit: 1
}