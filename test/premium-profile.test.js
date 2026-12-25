import test from 'node:test'
import assert from 'node:assert/strict'
import '../config.js'
import {
   grantPremium, revokePremium, premiumStatus, isPermanentPremium,
   PERMANENT_PREMIUM_EXPIRY, premiumStore
} from '../lib/premium.js'
import profile, { expBar, formatProfile } from '../plugins/user-info/profile.js'
import buyprem from '../plugins/user-info/premium.js'
import ownerPremium, { parsePremiumTarget } from '../plugins/owner/manage-premium.js'
import partnerPremium from '../plugins/partner/manage-premium.js'

globalThis.ownerNumber = '628111111111'
const DAY = 86400000
const makeUser = (extra = {}) => ({
   jid: '628222222222@s.whatsapp.net', lid: '777@lid', name: 'Budi',
   limit: 25, exp: 0, level: 1, energy: 100, premiumExpiry: 0,
   commandUsage: 0, banned: false, afkTimestamp: -1, afkContext: {}, afkReason: '',
   createdAt: 0, lastActiveAt: 0, lastSeen: 0, ...extra
})
const makeDb = users => ({
   users: new Map(users.map(user => [user.jid, user])),
   getUser(id) { return this.users.get(id) },
   getGroup() { return null },
   writes: 0,
   requestWrite() { this.writes++ }
})
const message = (extra = {}) => ({
   args: [], mentionedJid: [], sender: '628222222222@s.whatsapp.net', chat: '628222222222@s.whatsapp.net',
   replies: [],
   async reply(text) { this.replies.push(text) },
   ...extra
})
const ownerHandler = command => ownerPremium.find(handler => [].concat(handler.command).includes(command))

test('grant menumpuk dari sisa masa aktif, permanen tidak turun, revoke membersihkan', () => {
   const now = Date.now()
   const user = makeUser({ premiumExpiry: now + 5 * DAY, limit: 100 })
   const status = grantPremium(user, 30, now)
   assert.equal(status.remainingDays, 35)
   assert.equal(user.limit, 100, 'perpanjangan tidak menggandakan saldo')
   grantPremium(user, null, now)
   assert.equal(user.premiumExpiry, PERMANENT_PREMIUM_EXPIRY)
   assert.equal(premiumStatus(user, now).permanent, true)
   grantPremium(user, 7, now)
   assert.equal(isPermanentPremium(user), true, 'tambah hari tidak menurunkan permanen')
   revokePremium(user, now)
   assert.equal(user.premiumExpiry, 0)
   assert.ok(user.limit <= 25)
   const fresh = makeUser()
   grantPremium(fresh, 7, now)
   assert.equal(fresh.limit, 100, 'aktivasi pertama menambah selisih jatah premium')
})

test('profile diri tersamar, orang lain hanya mention tanpa JID/LID mentah', async () => {
   const me = makeUser({ exp: 150, commandUsage: 42, premiumExpiry: Date.now() + 10 * DAY, createdAt: Date.now() - DAY, lastActiveAt: Date.now() })
   const other = makeUser({ jid: '628333333333@s.whatsapp.net', lid: '888@lid', name: 'Sari', limit: 5 })
   const db = makeDb([me, other])
   const setting = { partner: [] }
   const sock = { user: {}, sent: [], async sendButton(chat, options) { this.sent.push({ chat, options }) } }
   await profile.run(message(), { sock, db, setting, isPrefix: '.' })
   const own = sock.sent[0].options.text
   assert.match(own, /\+628•••2222/)
   assert.doesNotMatch(own, /628222222222/)
   assert.match(own, /sisa 10 hari/)
   assert.match(own, /#1.*dari 2 pengguna/)
   assert.equal(sock.sent[0].options.buttons[0].id, '.buyprem')
   assert.match(sock.sent[0].options.fallbackText, /buyprem/)

   await profile.run(message({ mentionedJid: [other.jid], chat: '123@g.us', isGroup: true }),
      { sock, db, setting, isPrefix: '.' })
   const theirs = sock.sent[1].options
   assert.match(theirs.text, /@628333333333/)
   assert.doesNotMatch(theirs.text, /@s\.whatsapp\.net|888@lid/)
   assert.deepEqual(theirs.contextInfo.mentionedJid, [other.jid])
   assert.equal(expBar(makeUser({ exp: 250 })), '▰▰▰▰▰▱▱▱▱▱ 50%')
})

test('profile permanen dan user lama tanpa createdAt tampil jujur', () => {
   const user = makeUser({ premiumExpiry: PERMANENT_PREMIUM_EXPIRY })
   const db = makeDb([user])
   const { text } = formatProfile({ userData: user, db, sock: { user: {} }, setting: { partner: [] }, isSelf: true })
   assert.match(text, /Premium permanen/)
   assert.match(text, /ᴛᴇʀᴅᴀғᴛᴀʀ : -/)
})

test('buyprem list interaktif, pilih paket mencatat pending + cooldown, sudah premium bisa perpanjang', async () => {
   const user = makeUser()
   const db = makeDb([user])
   const setting = { partner: [], premiumStore: { prices: { 30: 'Rp25.000' }, paymentInfo: 'DANA 08xx', pending: [] } }
   const lists = [], buttons = []
   const sock = {
      user: {},
      async sendList(chat, options) { lists.push(options) },
      async sendButton(chat, options) { buttons.push(options) }
   }
   const ctx = args => ({ sock, db, user, setting, args, isPrefix: '.', isOwner: false })
   await buyprem.run(message(), ctx([]))
   assert.equal(lists[0].sections[0].rows.length, 4)
   assert.match(lists[0].fallbackText, /4x/)
   assert.match(lists[0].fallbackText, /JJAM/)

   const chosen = message({ args: ['30'] })
   await buyprem.run(chosen, ctx(['30']))
   assert.equal(premiumStore(setting).pending.length, 1)
   assert.equal(premiumStore(setting).pending[0].packageId, '30')
   assert.match(buttons[0].text, /wa\.me\/628111111111/)
   assert.match(buttons[0].buttons[0].url, /wa\.me/)

   const again = message({ args: ['30'] })
   await buyprem.run(again, ctx(['30']))
   assert.equal(premiumStore(setting).pending.length, 1)
   assert.match(again.replies[0], /baru saja tercatat/)

   user.premiumExpiry = Date.now() + 3 * DAY
   await buyprem.run(message(), ctx([]))
   assert.match(lists.at(-1).fallbackText, /sisa \*3 hari\*/)
   assert.match(lists.at(-1).fallbackText, /memperpanjang/)
})

test('owner addprem menumpuk + notifikasi + pending selesai, delprem/cekprem/listprem urut', async () => {
   const target = makeUser({ name: 'Target' })
   const sooner = makeUser({ jid: '628444444444@s.whatsapp.net', name: 'Segera', premiumExpiry: Date.now() + 2 * DAY })
   const permanent = makeUser({ jid: '628555555555@s.whatsapp.net', name: 'Selamanya', premiumExpiry: PERMANENT_PREMIUM_EXPIRY })
   const db = makeDb([target, sooner, permanent])
   const setting = { partner: [], premiumStore: { prices: {}, paymentInfo: '', pending: [{ jid: target.jid, packageId: '30', requestedAt: Date.now() }] } }
   const sent = []
   const sock = { user: { decodedId: '628999999999@s.whatsapp.net' }, async sendText(jid, text) { sent.push({ jid, text }) } }
   const handler = ownerHandler('addprem')
   const m = message({ chat: '123@g.us', mentionedJid: [target.jid], args: ['30'] })
   await handler.run(m, { sock, db, user: makeUser(), setting, args: ['30'], command: 'addprem', isPrefix: '.' })
   assert.ok(premiumStatus(target).remainingDays >= 29)
   assert.equal(premiumStore(setting).pending.length, 0)
   assert.equal(sent[0].jid, target.jid)
   assert.match(sent[0].text, /Premium aktif/)
   assert.match(m.replies[0], /pending.*ditutup/)

   const list = message()
   await ownerHandler('listprem').run(list, { sock, db, user: target, setting, args: [], command: 'listprem', isPrefix: '.' })
   assert.ok(list.replies[0].indexOf('Segera') < list.replies[0].indexOf('Target'))
   assert.ok(list.replies[0].indexOf('Target') < list.replies[0].indexOf('Selamanya'))

   const check = message({ mentionedJid: [permanent.jid] })
   await handler.run(check, { sock, db, user: target, setting, args: [], command: 'cekprem', isPrefix: '.' })
   assert.match(check.replies[0], /permanen/)

   const del = message({ chat: '123@g.us', mentionedJid: [target.jid] })
   await handler.run(del, { sock, db, user: target, setting, args: [], command: 'delprem', isPrefix: '.' })
   assert.equal(target.premiumExpiry, 0)
   assert.match(sent.at(-1).text, /dicabut/)
})

test('parse target owner fleksibel dan harga/info pembayaran tersimpan di setting', async () => {
   assert.deepEqual(parsePremiumTarget(message(), ['30', '628222222222']),
      { targetId: '628222222222@s.whatsapp.net', duration: 30 })
   assert.deepEqual(parsePremiumTarget(message({ quoted: { sender: '628222222222@s.whatsapp.net' } }), ['permanen']),
      { targetId: '628222222222@s.whatsapp.net', duration: null })

   const db = makeDb([])
   const setting = { partner: [] }
   const handler = ownerHandler('setpremprice')
   const m = message({ args: ['30', '25000'] })
   await handler.run(m, { db, setting, args: m.args, text: '30 25000', command: 'setpremprice', isPrefix: '.' })
   assert.equal(premiumStore(setting).prices['30'], 'Rp25.000')
   const pay = message({ args: ['DANA', '08xx'] })
   await handler.run(pay, { db, setting, args: pay.args, text: 'DANA 08xx a.n. Owner', command: 'setprempayment', isPrefix: '.' })
   assert.equal(premiumStore(setting).paymentInfo, 'DANA 08xx a.n. Owner')
})

test('partner +premium/-premium lama tetap jalan termasuk permanen', async () => {
   const target = makeUser()
   const db = makeDb([target])
   const setting = { partner: [] }
   const sent = []
   const sock = { user: { decodedId: '628999999999@s.whatsapp.net' }, async sendText(jid, text) { sent.push({ jid, text }) } }
   const m = message({ chat: '123@g.us', mentionedJid: [target.jid], args: ['7'] })
   await partnerPremium.run(m, { sock, db, setting, isPrefix: '.', command: '+premium' })
   assert.ok(premiumStatus(target).remainingDays >= 6)
   assert.match(m.replies[0], /Premium @628222222222 aktif sampai/)
   assert.equal(sent[0].jid, target.jid)

   const perm = message({ chat: '123@g.us', mentionedJid: [target.jid], args: ['permanen'] })
   await partnerPremium.run(perm, { sock, db, setting, isPrefix: '.', command: '+prem' })
   assert.equal(isPermanentPremium(target), true)

   const del = message({ chat: '123@g.us', mentionedJid: [target.jid], args: [] })
   await partnerPremium.run(del, { sock, db, setting, isPrefix: '.', command: '-premium' })
   assert.equal(target.premiumExpiry, 0)
})
