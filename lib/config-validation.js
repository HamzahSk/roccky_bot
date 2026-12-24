// Validasi konfigurasi yang hanya dijalankan di jalur start bot (socket.js),
// bukan saat config.js di-import. Dengan begitu check/test offline yang
// menyalin config.js.example tetap bisa memuat konfigurasi, tetapi bot
// sungguhan menolak start sebelum konek WhatsApp bila owner belum diatur —
// placeholder contoh tidak boleh menjadi owner siapa pun.

const PLACEHOLDER_PATTERNS = [
   /x/i, // mis. 628xxxxxxxxxx dari config.js.example
   /(.)\1{7,}/, // digit sama berulang, mis. 628111111111
   /^(?:0123456789|1234567890|9876543210)+$/ // urutan contoh yang jelas dummy
]

export const isValidOwnerNumber = value => {
   if (typeof value !== 'string' && typeof value !== 'number') return false
   const number = String(value).trim()
   // Format internasional digit saja (E.164: 8-15 digit, tanpa '+' dan tanpa
   // 0 di depan). Bentuk persis ini yang dibandingkan listener dengan JID
   // pengirim (`<ownerNumber>@s.whatsapp.net`), jadi spasi/strip/'+' ditolak
   // alih-alih diam-diam tidak pernah cocok.
   if (!/^[1-9]\d{7,14}$/.test(number)) return false
   return !PLACEHOLDER_PATTERNS.some(pattern => pattern.test(number))
}

export const assertValidOwnerNumber = (value = globalThis.ownerNumber) => {
   if (isValidOwnerNumber(value)) return String(value).trim()
   const error = new Error(
      'ownerNumber di config.js kosong, masih placeholder, atau bukan nomor ' +
      'internasional yang valid. Isi ownerNumber dengan nomor WhatsApp owner ' +
      'Anda (digit saja, mis. diawali 628 untuk Indonesia, tanpa \'+\' atau spasi) ' +
      'lalu start ulang bot.'
   )
   // Kode khusus agar socket.js keluar dengan status "operator intervention"
   // (78) dan supervisor tidak me-restart worker dalam loop.
   error.code = 'ERR_INVALID_OWNER_NUMBER'
   throw error
}
