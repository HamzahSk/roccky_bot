import test from 'node:test'
import assert from 'node:assert/strict'
import '../config.js'
import joinreq from '../plugins/group/joinreq.js'
import groupLink from '../plugins/group/group-link.js'
import manageMember from '../plugins/admin-tools/manage-member.js'

const { default: loadFunc } = await import('#func')
await loadFunc()

const makeMessage = (extra = {}) => ({
   chat: '120363000000000000@g.us',
   sender: '628999999999@s.whatsapp.net',
   replies: [],
   async reply(text) {
      this.replies.push(text)
      return text
   },
   ...extra
})

test('joinreq aliases list, approve, and reject instead of falling through to reject', async () => {
   assert.deepEqual(joinreq.command, ['joinreq', 'accjoin', 'rejjoin'])
   assert.deepEqual(joinreq.hidden, ['pendingjoin', 'approvejoin', 'rejectjoin'])
   assert.equal(joinreq.category, 'group')
   assert.equal(joinreq.admin, true)

   const requests = [{ jid: '628111111111@s.whatsapp.net' }, { jid: '628222222222@s.whatsapp.net' }]
   for (const [command, args, expectedAction, expectedJid] of [
      ['joinreq', [], undefined, undefined],
      ['pendingjoin', ['1'], undefined, undefined],
      ['accjoin', ['1'], 'approve', requests[0].jid],
      ['approvejoin', ['1'], 'approve', requests[0].jid],
      ['rejjoin', ['2'], 'reject', requests[1].jid],
      ['rejectjoin', ['2'], 'reject', requests[1].jid]
   ]) {
      const updates = []
      const sock = {
         async groupRequestParticipantsList(chat) {
            assert.equal(chat, '120363000000000000@g.us')
            return requests
         },
         async groupRequestParticipantsUpdate(chat, jids, action) {
            updates.push([chat, jids, action])
            return [{ jid: jids[0], status: 200 }]
         }
      }
      const m = makeMessage()
      await joinreq.run(m, { sock, isPrefix: '.', command, args })
      if (!expectedAction) {
         assert.deepEqual(updates, [], command)
         assert.ok(m.replies.at(-1).includes('@628111111111'), command)
         assert.ok(m.replies.at(-1).includes('.accjoin 1'), command)
      }
      else {
         assert.deepEqual(updates, [[m.chat, [expectedJid], expectedAction]], command)
         assert.match(m.replies.at(-1), new RegExp(`Successfully ${expectedAction}d`), command)
      }
   }
})

test('gclink requires a group admin as well as an admin bot', async () => {
   assert.equal(groupLink.command, 'gclink')
   assert.equal(groupLink.category, 'group')
   assert.equal(groupLink.group, true)
   assert.equal(groupLink.admin, true)
   assert.equal(groupLink.botAdmin, true)

   const m = makeMessage()
   await groupLink.run(m, { sock: { async groupInviteCode() { return 'InviteCode123' } } })
   assert.match(m.replies.at(-1), /https:\/\/chat\.whatsapp\.com\/InviteCode123/)
})

const siderContext = (updateResult) => {
   const ownerJid = `${global.ownerNumber}@s.whatsapp.net`
   const partnerJid = '628111111111@s.whatsapp.net'
   const botJid = '628222222222@s.whatsapp.net'
   const adminJid = '628333333333@s.whatsapp.net'
   const siderJids = ['628444444444@s.whatsapp.net', '628555555555@s.whatsapp.net']
   const activeJid = '628666666666@s.whatsapp.net'
   const participant = (phoneNumber, extra = {}) => ({
      id: `${phoneNumber.split('@')[0]}-lid@lid`,
      lid: `${phoneNumber.split('@')[0]}-lid@lid`,
      phoneNumber,
      admin: null,
      ...extra
   })
   const updates = []
   const sock = {
      user: { decodedId: botJid, decodedLid: '628222222222-lid@lid' },
      async groupParticipantsUpdate(chat, jids, action) {
         updates.push([chat, [...jids], action])
         return updateResult ? updateResult(jids) : jids.map(jid => ({ jid, status: 200 }))
      }
   }
   const context = {
      sock,
      group: { participants: { [activeJid]: { messages: 5, lastSeen: Date.now() } } },
      groupMetadata: {
         participants: [
            participant(ownerJid),
            participant(partnerJid),
            participant(botJid),
            participant(adminJid, { admin: 'admin' }),
            participant(siderJids[0]),
            participant(siderJids[1]),
            participant(activeJid)
         ]
      },
      setting: { partner: [partnerJid] },
      isPrefix: '.',
      command: 'sider',
      args: ['-y']
   }
   return { context, updates, ownerJid, partnerJid, botJid, adminJid, siderJids, activeJid }
}

test('sider -y removes ordinary inactive members but never owner, partner, bot, or admins', async () => {
   const { context, updates, ownerJid, partnerJid, botJid, adminJid, siderJids, activeJid } = siderContext()
   const m = makeMessage()
   await manageMember.run(m, context)
   assert.deepEqual(updates, [[m.chat, siderJids, 'remove']])
   for (const protectedJid of [ownerJid, partnerJid, botJid, adminJid, activeJid])
      assert.ok(!m.replies.join('\n').includes(`@${protectedJid.split('@')[0]}`), protectedJid)
   for (const siderJid of siderJids)
      assert.ok(m.replies.join('\n').includes(`@${siderJid.split('@')[0]}`), siderJid)

   const list = siderContext()
   const listMessage = makeMessage()
   await manageMember.run(listMessage, { ...list.context, args: [] })
   assert.deepEqual(list.updates, [])
   assert.ok(!listMessage.replies.join('\n').includes(`@${global.ownerNumber}`))
})

test('sider -y reports participants whose removal status is not 200', async () => {
   const { context, siderJids } = siderContext(jids => [
      { jid: jids[0], status: '200' },
      { jid: jids[1], status: 403 }
   ])
   const m = makeMessage()
   await manageMember.run(m, context)
   assert.match(m.replies.at(-1), /Failed to remove 1 inactive member/)
   assert.ok(m.replies.at(-1).includes(`@${siderJids[1].split('@')[0]}`))
   assert.ok(!m.replies.at(-1).includes(`@${siderJids[0].split('@')[0]}`))
})
