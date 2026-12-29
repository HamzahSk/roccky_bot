import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isValidOwnerNumber, assertValidOwnerNumber } from '../lib/config-validation.js'

test('ownerNumber placeholder, kosong, dan tidak valid ditolak', () => {
   for (const value of [
      undefined, null, '', '   ', '628xxxxxxxxxx', '62xxxxxxxxxxxx',
      '081234567890', '+628123456789', '62812 3456 789', '62812-3456-789',
      '62812', '6281234567890123456', '628111111111', '1234567890',
      'bukan-nomor', {}, []
   ]) {
      assert.equal(isValidOwnerNumber(value), false, String(value))
      assert.throws(
         () => assertValidOwnerNumber(value),
         error => error.code === 'ERR_INVALID_OWNER_NUMBER' && /ownerNumber/.test(error.message),
         String(value)
      )
   }
})

test('ownerNumber internasional yang valid diterima', () => {
   for (const value of ['628123456789', '6281234567890', '14155552671', '447911123456'])
      assert.equal(assertValidOwnerNumber(value), value)
})

test('import config.js.example tidak throw, tetapi owner placeholder-nya ditolak saat start', async t => {
   // Salin contoh ke file .mjs di dalam repo agar import 'lru-cache' tetap
   // ter-resolve; ini meniru `cp config.js.example config.js` untuk check
   // offline. Import tidak boleh throw — penolakan hanya di jalur start.
   const directory = await mkdtemp(join(resolve('.'), '.tmp-config-example-'))
   t.after(() => rm(directory, { recursive: true, force: true }))
   const copy = join(directory, 'config.mjs')
   await writeFile(copy, await readFile(resolve('config.js.example'), 'utf8'))

   const previousOwner = globalThis.ownerNumber
   const previousGateway = globalThis.aiGateway
   t.after(() => {
      globalThis.ownerNumber = previousOwner
      globalThis.aiGateway = previousGateway
   })
   delete globalThis.freeTheAi
   delete globalThis.logFlareApi
   delete globalThis.proxyUrl
   delete globalThis.groqApiKeys

   await import(pathToFileURL(copy).href)

   assert.equal(isValidOwnerNumber(globalThis.ownerNumber), false)
   assert.throws(() => assertValidOwnerNumber(), /ownerNumber/)
   assert.equal(isValidOwnerNumber(globalThis.botNumber), false)
   // Field mati/secret lama tidak boleh kembali ke template.
   assert.equal(globalThis.freeTheAi, undefined)
   assert.equal(globalThis.logFlareApi, undefined)
   assert.equal(globalThis.proxyUrl, undefined)
   assert.equal(globalThis.groqApiKeys, undefined)
   assert.equal(globalThis.googleApiKey, undefined)
   assert.equal(globalThis.apiSecret, '')
   assert.equal(globalThis.saluranJid, '')
   assert.equal(globalThis.donateUrl, '')
   // Kontrak gateway: kosong = agent nonaktif aman.
   assert.deepEqual(globalThis.aiGateway, {
      apiKey: '',
      model: '',
      endpoint: 'https://api.openai.com/v1',
      apiType: 'auto',
      streamThinking: true,
      timeoutMs: 60000,
      maxResponseBytes: 1048576
   })
})
