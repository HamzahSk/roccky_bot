// Abstraksi provider temp-mail untuk login OTP per user.
// Provider yang tersedia:
//   temp-mail-id  temp-mail.id, Livewire HTTP-only (tanpa browser),
//                 mailbox terikat cookie sesi
//   generator-email generator.email, inbox publik per alamat (domain
//                 .com dll; siapa pun yang tahu alamat bisa membaca)
//   gptmail       mail.chatgpt.org.uk, inbox dibuka per alamat
// Urutan default temp-mail-id, generator-email, lalu GPTMail: domain
// GPTMail ditolak DeepArena, jadi provider mailbox langsung dicoba
// lebih dulu dan GPTMail jadi cadangan terakhir. CapCut TIDAK memakai
// abstraksi ini (tetap GPTMail langsung, jalur yang sudah terbukti di
// sana).
// tempMailReceiveCode menjalankan satu percobaan penuh per provider:
// buat inbox -> sendCode(email) -> tunggu OTP. Fallback ke provider
// berikutnya bila buat inbox gagal, sendCode menolak email/domain,
// atau OTP tidak kunjung masuk; captcha/rate-limit dari layanan
// tujuan TIDAK diulang ke provider lain (tidak akan membantu dan
// bisa memperparah blokir). State cookie provider tidak pernah
// keluar dari fungsi ini; yang dikembalikan hanya email+provider+kode.
import { gptmailCreateInbox, gptmailWaitForCode } from './scrapers/gptmail.js'
import { tempMailIdCreateInbox, tempMailIdWaitForCode } from './scrapers/temp-mail-id.js'
import { generatorEmailCreateInbox, generatorEmailWaitForCode } from './scrapers/generator-email.js'

export const TEMP_MAIL_PROVIDERS = {
   'temp-mail-id': {
      label: 'TempMail.id',
      createInbox: tempMailIdCreateInbox,
      waitForCode: tempMailIdWaitForCode
   },
   'generator-email': {
      label: 'Generator.email',
      createInbox: generatorEmailCreateInbox,
      waitForCode: generatorEmailWaitForCode
   },
   gptmail: {
      label: 'GPTMail',
      createInbox: async options => ({ ...(await gptmailCreateInbox(options)), provider: 'gptmail' }),
      waitForCode: (inbox, options) => gptmailWaitForCode(inbox.email, options)
   }
}
export const TEMP_MAIL_DEFAULT_ORDER = ['temp-mail-id', 'generator-email', 'gptmail']

export class TempMailError extends Error {
   constructor(message, attempts = []) {
      super(message)
      this.name = 'TempMailError'
      this.code = 'TEMP_MAIL_ALL_FAILED'
      this.attempts = attempts
   }
}

// Error layanan tujuan yang tidak layak diulang ke provider lain:
// captcha dan rate-limit menempel ke IP/akun, bukan ke domain email.
const noFallback = error =>
   /CAPTCHA|RATE/.test(String(error?.code || '')) ||
   /captcha/i.test(String(error?.message || ''))

// sendCode(email) wajib: meminta layanan tujuan mengirim OTP.
// options: { providers, timeoutMs (per provider), pollIntervalMs,
//            since, signal, fetchImpl, onProgress(label, stage),
//            providerImpls (test) }
// => { email, provider, code }
export const tempMailReceiveCode = async (sendCode, options = {}) => {
   if (typeof sendCode !== 'function')
      throw new TempMailError('Fungsi kirim kode OTP tidak tersedia.')
   const impls = options.providerImpls || TEMP_MAIL_PROVIDERS
   const order = (options.providers || TEMP_MAIL_DEFAULT_ORDER)
      .filter(name => impls[name])
   if (!order.length) throw new TempMailError('Tidak ada provider temp-mail yang tersedia.')
   const attempts = []
   for (const name of order) {
      const provider = impls[name]
      const label = provider.label || name
      try {
         options.onProgress?.(label, 'inbox')
         const inbox = await provider.createInbox(options)
         const since = options.since ?? Date.now()
         options.onProgress?.(label, 'send')
         await sendCode(inbox.email)
         options.onProgress?.(label, 'wait')
         const code = await provider.waitForCode(inbox, {
            ...options, since,
            timeoutMs: options.timeoutMs ?? 120000
         })
         return { email: inbox.email, provider: name, code }
      } catch (error) {
         if (options.signal?.aborted) throw error
         attempts.push({ provider: name, code: error?.code || null })
         if (noFallback(error)) throw error
         // Provider berikutnya dicoba; alasan per provider diringkas
         // di error akhir tanpa isi email/OTP/cookie.
      }
   }
   const summary = attempts
      .map(item => `${impls[item.provider]?.label || item.provider}${item.code ? ` (${item.code})` : ''}`)
      .join(', ')
   throw new TempMailError(
      `Semua provider temp-mail gagal (${summary}). Domain email sementara mungkin diblokir layanan tujuan, atau inbox tidak menerima OTP. Coba lagi nanti, atau login cookie sendiri.`,
      attempts)
}
