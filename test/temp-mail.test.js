import assert from 'node:assert/strict'
import test from 'node:test'
import { tempMailReceiveCode, TEMP_MAIL_DEFAULT_ORDER, TEMP_MAIL_PROVIDERS } from '../lib/temp-mail.js'

test('temp-mail: urutan default TempMail.id lalu generator.email', () => {
   assert.deepEqual(TEMP_MAIL_DEFAULT_ORDER, ['temp-mail-id', 'generator-email'])
   assert.deepEqual(Object.keys(TEMP_MAIL_PROVIDERS), ['temp-mail-id', 'generator-email'])
   assert.equal(TEMP_MAIL_PROVIDERS['temp-mail-id'].label, 'TempMail.id')
})

test('temp-mail: fallback provider saat domain ditolak, captcha tidak diulang', async () => {
   const tried = []
   const impls = {
      'temp-mail-id': {
         label: 'TempMail.id',
         createInbox: async () => ({ email: 'a@nuvox.email', provider: 'temp-mail-id' }),
         waitForCode: async () => '111111'
      },
      'generator-email': {
         label: 'Generator.email',
         createInbox: async () => ({ email: 'b@casaderta.com', provider: 'generator-email' }),
         waitForCode: async () => '222222'
      }
   }
   // Domain provider pertama ditolak layanan tujuan -> provider kedua.
   const result = await tempMailReceiveCode(async email => {
      tried.push(email)
      if (email.endsWith('@nuvox.email')) {
         const error = new Error('domain diblokir'); error.code = 'DEEPARENA_HTTP'; throw error
      }
   }, { providerImpls: impls })
   assert.deepEqual(tried, ['a@nuvox.email', 'b@casaderta.com'])
   assert.equal(result.provider, 'generator-email')
   assert.equal(result.code, '222222')

   // Captcha layanan tujuan: berhenti, tidak coba provider lain.
   let sends = 0
   await assert.rejects(tempMailReceiveCode(async () => {
      sends++
      const error = new Error('captcha'); error.code = 'DEEPARENA_CAPTCHA'; throw error
   }, { providerImpls: impls }), /captcha/)
   assert.equal(sends, 1)

   // Semua gagal: ringkasan provider tanpa email/OTP.
   await assert.rejects(tempMailReceiveCode(async () => {
      const error = new Error('ditolak'); error.code = 'DEEPARENA_HTTP'; throw error
   }, { providerImpls: impls }),
   error => error.code === 'TEMP_MAIL_ALL_FAILED' &&
      /TempMail\.id/.test(error.message) && /Generator\.email/.test(error.message) &&
      !error.message.includes('@'))
})
