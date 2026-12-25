import assert from 'node:assert/strict'
import test from 'node:test'

import {
   boardPins, cleanPin, getPin, lensByUrl, searchGifs, searchPins, searchVideos,
   stalkAccount, visualSearch
} from '../lib/scrapers/pinterest.js'
import pinPlugin, { pinToDownload } from '../plugins/download/pin.js'
import explorePlugin, { parsePinSearchArgs } from '../plugins/explore/pinterest.js'

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
const rr = (data, extra = {}) => json({ resource_response: { data, ...extra } })
const mock = routes => {
   const calls = []
   const fetchImpl = async url => {
      calls.push(String(url))
      const route = routes.find(([needle]) => String(url).includes(needle))
      if (!route) return json({}, 404)
      return typeof route[1] === 'function' ? route[1](url) : route[1]
   }
   return { fetchImpl, calls }
}
const imgPin = (id, extra = {}) => ({
   id, type: 'pin', title: `Pin ${id}`, repin_count: 7,
   pinner: { username: 'alice', full_name: 'Alice' },
   images: { orig: { url: `https://i.pinimg.com/originals/${id}.jpg`, width: 800, height: 1000 } },
   ...extra
})

test('cleanPin: image/video/gif/carousel/story dan media non-pinimg dibuang', () => {
   assert.equal(cleanPin(imgPin('111111')).kind, 'image')
   const video = cleanPin(imgPin('222222', {
      videos: { video_list: { V_HLS: { url: 'https://v1.pinimg.com/a.m3u8' }, V_720P: { url: 'https://v1.pinimg.com/videos/720p/a.mp4', width: 720, height: 1280 } } }
   }))
   assert.equal(video.kind, 'video')
   assert.equal(video.media[0].type, 'video')
   const gif = cleanPin(imgPin('333333', { images: { orig: { url: 'https://i.pinimg.com/originals/a.gif' } } }))
   assert.equal(gif.kind, 'gif')
   const carousel = cleanPin(imgPin('444444', {
      carousel_data: { carousel_slots: [{ images: { '736x': { url: 'https://i.pinimg.com/736x/a.jpg', width: 736 } } }, { images: { '736x': { url: 'https://evil.test/b.jpg' } } }] }
   }))
   assert.equal(carousel.kind, 'carousel')
   assert.equal(carousel.media.length, 1)
   const story = cleanPin(imgPin('555555', {
      story_pin_data: { pages: [{ blocks: [{ block_type: 3, video: { video_list: { V_HLS: { url: 'https://v1.pinimg.com/s.m3u8' } } } }] }] }
   }))
   assert.equal(story.kind, 'story')
   assert.equal(story.media[0].type, 'hls')
})

test('search pins/videos/gifs + bookmark, error tanpa bocor body', async () => {
   const search = mock([['BaseSearchResource', () => rr({ results: [imgPin('111111'), imgPin('222222', { images: { orig: { url: 'https://i.pinimg.com/originals/g.gif' } } })] }, { bookmark: 'bm1' })]])
   const pins = await searchPins('kucing', { limit: 5, ...search })
   assert.equal(pins.results.length, 2)
   assert.equal(pins.bookmark, 'bm1')
   const videos = await searchVideos('kucing', { limit: 5, ...search })
   assert.equal(videos.scope, 'videos')
   const gifs = await searchGifs('kucing', { limit: 5, ...search })
   assert.deepEqual(gifs.results.map(pin => pin.kind), ['gif'])
   const blocked = mock([['BaseSearchResource', () => json({ resource_response: { error: { message: 'SECRET-BODY' } } }, 403)]])
   await assert.rejects(searchPins('x', blocked), error => error.code === 'DOWNLOADER_BLOCKED' && !error.message.includes('SECRET'))
   await assert.rejects(searchPins('  ', mock([])), { code: 'PINTEREST_BAD_QUERY' })
})

test('getPin id/URL, stalk, board, visual, lens jujur', async () => {
   const api = mock([
      ['PinResource', () => rr(imgPin('123456789'))],
      ['UserResource', () => rr({ id: '9', username: 'alice', full_name: 'Alice', follower_count: 10, pin_count: 3, board_count: 1 })],
      ['BoardsFeedResource', () => rr([{ type: 'board', id: '777777', name: 'Ide', url: '/alice/ide/', pin_count: 3 }])],
      ['UserPinsResource', () => rr([imgPin('111111')])],
      ['BoardFeedResource', () => rr([imgPin('222222')], { bookmark: '-end-' })],
      ['ApiResource', () => rr([{ id: '333333', title: 'Mirip', image_large_url: 'https://i.pinimg.com/736x/m.jpg', repin_count: 2 }])]
   ])
   assert.equal((await getPin('123456789', api)).url, 'https://www.pinterest.com/pin/123456789/')
   assert.equal((await getPin('https://id.pinterest.com/pin/123456789/', api)).id, '123456789')
   await assert.rejects(getPin('https://pinterest.com.evil.test/pin/123456789/', mock([])), { code: 'DOWNLOADER_BAD_URL' })
   const user = await stalkAccount('@alice', api)
   assert.equal(user.followers, 10)
   assert.equal(user.boards[0].name, 'Ide')
   assert.equal(user.pins.length, 1)
   const board = await boardPins('777777', '/alice/ide/', api)
   assert.equal(board.results.length, 1)
   assert.equal(board.bookmark, null)
   const similar = await visualSearch('123456789', api)
   assert.equal(similar.results[0].title, 'Mirip')
   await assert.rejects(lensByUrl(), { code: 'PINTEREST_LENS_NOT_LIVE' })
})

test('plugin download: carousel jadi album data, HLS-only jujur', async () => {
   const data = pinToDownload({
      title: 'Judul', pinner: { username: 'alice' }, saves: 5, url: 'https://www.pinterest.com/pin/1/',
      media: [{ type: 'image', url: 'https://i.pinimg.com/originals/a.jpg' }, { type: 'image', url: 'https://i.pinimg.com/originals/b.jpg' }]
   })
   assert.equal(data.media.length, 2)
   assert.match(data.title, /@alice/)
   assert.equal(pinToDownload({ media: [{ type: 'hls', url: 'https://v1.pinimg.com/a.m3u8' }] }).hlsOnly, true)

   const replies = [], sent = []
   const m = { chat: '1@s.whatsapp.net', react: async () => {}, reply: async text => replies.push(text) }
   const sock = {}
   const Func = { sendDownloaderMedia: async (mm, ss, ff, payload) => sent.push(payload) }
   const Scrap = { getPin: async () => ({ title: 'V', media: [{ type: 'video', url: 'https://v1.pinimg.com/videos/720p/a.mp4' }], url: 'https://www.pinterest.com/pin/123456789/' }) }
   await pinPlugin.run(m, { sock, Func, Scrap, isPrefix: '.', command: 'pin', args: ['123456789'] })
   assert.equal(sent[0].media[0].type, 'video')
   Scrap.getPin = async () => ({ media: [{ type: 'hls', url: 'https://v1.pinimg.com/a.m3u8' }], url: 'https://www.pinterest.com/pin/123456789/' })
   await pinPlugin.run(m, { sock, Func, Scrap, isPrefix: '.', command: 'pin', args: ['123456789'] })
   assert.match(replies.at(-1), /HLS/)
})

test('plugin explore: list interaktif + fallback, --jumlah, command terdaftar', async () => {
   assert.deepEqual(parsePinSearchArgs('fern x stark --jumlah 5'), { query: 'fern x stark', limit: 5 })
   assert.equal(parsePinSearchArgs('x --jumlah=99').limit, 20)
   assert.deepEqual(explorePlugin.command, ['pinimg', 'pinvid', 'pingif', 'pinstalk', 'pinboard', 'pinmirip'])
   const lists = [], replies = []
   const m = { chat: '1@s.whatsapp.net', react: async () => {}, reply: async text => replies.push(text) }
   const sock = { sendList: async (jid, options) => lists.push(options) }
   const Scrap = { searchVideos: async () => ({ results: [{ id: '123456789', kind: 'video', title: 'Kucing', pinner: { username: 'alice' }, saves: 3 }] }) }
   await explorePlugin.run(m, { sock, Scrap, isPrefix: '.', command: 'pinvid', text: 'kucing --jumlah 3', args: ['kucing'] })
   assert.equal(lists[0].sections[0].rows[0].id, '.pin 123456789')
   assert.match(lists[0].fallbackText, /\.pin 123456789/)
   const noList = {}
   await explorePlugin.run(m, { sock: noList, Scrap, isPrefix: '.', command: 'pinvid', text: 'kucing', args: ['kucing'] })
   assert.match(replies.at(-1), /Kucing/)
})
