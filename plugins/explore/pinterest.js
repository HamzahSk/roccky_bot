// Pencarian Pinterest (terpisah dari downloader .pin di download/pin.js):
// .pinimg/.pinvid/.pingif cari pin, .pinstalk akun, .pinboard isi board,
// .pinmirip visual search dari pin yang sudah ada.
import {
   boardPins, searchGifs, searchPins, searchVideos, stalkAccount, visualSearch
} from '../../lib/scrapers/pinterest.js'
import { reportError } from '../../lib/runtime.js'

const truncate = (value, max) => {
   const text = String(value || '')
   return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
export const parsePinSearchArgs = text => {
   const tokens = String(text || '').trim().split(/\s+/).filter(Boolean)
   let limit = 10
   const rest = []
   for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] === '--jumlah' && tokens[i + 1]) { limit = Number(tokens[++i]) || limit; continue }
      const match = tokens[i].match(/^--jumlah=(\d+)$/)
      if (match) { limit = Number(match[1]); continue }
      rest.push(tokens[i])
   }
   return { query: rest.join(' '), limit: Math.min(20, Math.max(1, limit)) }
}
const pinLine = (pin, index, prefix) => [
   `${index + 1}. *${pin.title || 'Tanpa judul'}* (${pin.kind})`,
   pin.pinner?.username ? `   @${pin.pinner.username}${pin.saves != null ? ` • ${pin.saves.toLocaleString('id-ID')} saves` : ''}` : '',
   `   ${prefix}pin ${pin.id}`
].filter(Boolean).join('\n')

const sendPinList = async (m, sock, prefix, heading, pins) => {
   const fallbackText = [heading, '', ...pins.map((pin, i) => pinLine(pin, i, prefix))].join('\n')
   if (typeof sock?.sendList === 'function' && pins.length) {
      try {
         await sock.sendList(m.chat, {
            title: '📌 Pinterest',
            text: heading,
            buttonText: 'Pilih Pin',
            footer: 'Ketuk pin untuk mengunduhnya',
            sections: [{
               title: heading,
               rows: pins.slice(0, 10).map(pin => ({
                  title: truncate(pin.title || 'Tanpa judul', 24),
                  description: truncate([pin.kind, pin.pinner?.username && `@${pin.pinner.username}`, pin.saves != null && `${pin.saves} saves`].filter(Boolean).join(' • '), 72),
                  id: `${prefix}pin ${pin.id}`
               }))
            }],
            quoted: m,
            fallbackText
         })
         return
      } catch { /* fall through to plain text */ }
   }
   await m.reply(fallbackText)
}

const SEARCH = {
   pinimg: { label: 'gambar', run: searchPins },
   pins: { label: 'gambar', run: searchPins },
   pinvid: { label: 'video', run: searchVideos },
   pingif: { label: 'GIF', run: searchGifs }
}

export default {
   command: ['pinimg', 'pinvid', 'pingif', 'pinstalk', 'pinboard', 'pinmirip'],
   hidden: 'pins',
   category: 'explore',
   async run(m, {
      sock, Scrap, isPrefix, command, text, args
   }) {
      try {
         const api = {
            searchPins: Scrap?.searchPins || searchPins,
            searchVideos: Scrap?.searchVideos || searchVideos,
            searchGifs: Scrap?.searchGifs || searchGifs,
            stalkAccount: Scrap?.stalkAccount || stalkAccount,
            boardPins: Scrap?.boardPins || boardPins,
            visualSearch: Scrap?.visualSearch || visualSearch
         }
         if (SEARCH[command]) {
            const { query, limit } = parsePinSearchArgs(text)
            if (!query) return m.reply(`👉🏻 *Example*: ${isPrefix + command} fern x stark --jumlah 5`)
            await m.react('🕒')
            const searchFn = command === 'pinvid' ? api.searchVideos : command === 'pingif' ? api.searchGifs : api.searchPins
            const { results } = await searchFn(query, { limit })
            if (!results.length) return m.reply(`❌ Tidak ada ${SEARCH[command].label} Pinterest untuk “${query}”.`)
            return sendPinList(m, sock, isPrefix, `📌 Pinterest ${SEARCH[command].label}: ${query}`, results)
         }
         if (command === 'pinstalk') {
            const username = args?.[0]
            if (!username) return m.reply(`👉🏻 *Example*: ${isPrefix + command} pinterest`)
            await m.react('🕒')
            const user = await api.stalkAccount(username)
            const lines = [
               `📌 *${user.fullName || user.username}* (@${user.username})`,
               user.about || '',
               `👥 ${user.followers?.toLocaleString('id-ID') ?? '-'} followers • ${user.following?.toLocaleString('id-ID') ?? '-'} following`,
               `📌 ${user.pinCount?.toLocaleString('id-ID') ?? '-'} pin • ${user.boardCount?.toLocaleString('id-ID') ?? '-'} board`,
               user.website ? `🌐 ${user.website}` : '',
               user.url
            ].filter(Boolean)
            if (user.boards.length) {
               lines.push('', '*Board:*', ...user.boards.slice(0, 10).map((board, i) =>
                  `${i + 1}. ${board.name} (${board.pinCount ?? '-'} pin)\n   ${isPrefix}pinboard ${board.id} ${board.url}`))
            }
            await m.reply(lines.join('\n'))
            if (user.pins.length) return sendPinList(m, sock, isPrefix, `📌 Pin terbaru @${user.username}`, user.pins.slice(0, 10))
            return undefined
         }
         if (command === 'pinboard') {
            const [boardId, boardUrl] = args || []
            if (!boardId || !boardUrl) return m.reply(`👉🏻 *Example*: ${isPrefix + command} <id board> /username/nama-board/ (dari ${isPrefix}pinstalk)`)
            await m.react('🕒')
            const { results } = await api.boardPins(boardId, boardUrl, { limit: 20 })
            if (!results.length) return m.reply('❌ Board ini kosong atau tidak publik.')
            return sendPinList(m, sock, isPrefix, '📌 Isi board Pinterest', results)
         }
         // pinmirip
         const input = args?.[0]
         if (!input) return m.reply(`👉🏻 *Example*: ${isPrefix + command} https://www.pinterest.com/pin/543387511310747191/`)
         await m.react('🕒')
         const { results } = await api.visualSearch(input, { limit: 20 })
         if (!results.length) return m.reply('❌ Tidak ada pin serupa yang ditemukan.')
         return sendPinList(m, sock, isPrefix, '📌 Pin serupa (visual search)', results)
      }
      catch (error) {
         if (error?.name !== 'DownloaderError') reportError('Plugin explore/pinterest', error)
         await m.reply('❌ ' + (error?.name === 'DownloaderError' ? error.message : 'Gagal mengambil data Pinterest.'))
      }
   },
   limit: 1
}
