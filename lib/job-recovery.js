// lib/job-recovery.js — Pemulihan task berdurasi panjang lintas restart.
//
// Task yang berjalan lama (render GitHub Actions, download, chat AI,
// task async provider) dicatat sebagai job persisten di database SEBELUM
// kerja eksternal dimulai. Bila proses bot mati/restart di tengah jalan,
// recoverJobs() saat koneksi WhatsApp terbuka memanggil handler terdaftar
// untuk tipe job itu: melanjutkan polling task provider yang sama bila
// memungkinkan, atau mengulang kerja yang idempoten dari sisi user.
// Job yang kedaluwarsa, kehabisan attempts, atau tipenya tidak dikenal
// diberi tahu ke chat asal dan limit-nya direfund.
//
// Payload hanya boleh berisi data serializable yang aman: tanpa secret,
// cookie, token, kredensial, atau buffer media. Sesi terenkripsi tetap di
// record user; job cukup merujuk pengirimnya.
import { randomUUID } from 'node:crypto'
import { reportError } from './runtime.js'

export const JOB_DEFAULT_TTL_MS = 24 * 60 * 60 * 1000
export const JOB_MAX_ATTEMPTS = 3
export const JOB_MAX_PAYLOAD_BYTES = 64 * 1024

const SECRET_KEY = /(cookie|token|secret|password|passwd|authorization|api[-_]?key|credential|session[-_]?key|private[-_]?key)/i

const handlers = new Map()
// Job yang sedang dikerjakan proses ini (dibuat di sini atau sedang
// dipulihkan). Reconnect tidak boleh memulihkan ulang job yang sama.
const claimed = new Set()

export class JobRecoveryError extends Error {
   constructor(message, code = 'JOB_RECOVERY_ERROR') {
      super(message)
      this.name = 'JobRecoveryError'
      this.code = code
   }
}

export const registerJobHandler = (type, handler, { ttlMs = JOB_DEFAULT_TTL_MS, maxAttempts = JOB_MAX_ATTEMPTS, label } = {}) => {
   if (typeof type !== 'string' || !type.trim()) throw new TypeError('Tipe job harus string non-kosong.')
   if (typeof handler !== 'function') throw new TypeError(`Handler job ${type} harus fungsi.`)
   handlers.set(type, {
      handler,
      ttlMs: Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : JOB_DEFAULT_TTL_MS,
      maxAttempts: Number.isSafeInteger(maxAttempts) && maxAttempts > 0 ? maxAttempts : JOB_MAX_ATTEMPTS,
      label: typeof label === 'string' && label ? label : type
   })
}

export const jobHandlerTypes = () => [...handlers.keys()]

// Validasi payload: plain JSON, ukuran terbatas, tanpa kunci secret dan
// tanpa buffer/typed array/fungsi di kedalaman mana pun.
export const validateJobPayload = payload => {
   const seen = new Set()
   const walk = value => {
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return
      if (Array.isArray(value)) {
         if (seen.has(value)) throw new JobRecoveryError('Payload job sirkular tidak bisa disimpan.', 'JOB_PAYLOAD_INVALID')
         seen.add(value)
         for (const item of value) walk(item)
         seen.delete(value)
         return
      }
      if (typeof value === 'object') {
         if (Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Date)
            throw new JobRecoveryError('Payload job tidak boleh berisi buffer/media mentah.', 'JOB_PAYLOAD_INVALID')
         if (seen.has(value)) throw new JobRecoveryError('Payload job sirkular tidak bisa disimpan.', 'JOB_PAYLOAD_INVALID')
         seen.add(value)
         for (const [key, item] of Object.entries(value)) {
            if (SECRET_KEY.test(key))
               throw new JobRecoveryError(`Payload job tidak boleh berisi secret (kunci "${key}").`, 'JOB_PAYLOAD_SECRET')
            walk(item)
         }
         seen.delete(value)
         return
      }
      throw new JobRecoveryError('Payload job harus data JSON sederhana.', 'JOB_PAYLOAD_INVALID')
   }
   walk(payload ?? {})
   const bytes = Buffer.byteLength(JSON.stringify(payload ?? {}), 'utf8')
   if (bytes > JOB_MAX_PAYLOAD_BYTES)
      throw new JobRecoveryError('Payload job terlalu besar untuk disimpan.', 'JOB_PAYLOAD_TOO_LARGE')
   return payload ?? {}
}

const jobsOf = db => {
   if (!db || typeof db !== 'object') throw new TypeError('job-recovery memerlukan database.')
   if (!(db.jobs instanceof Map)) db.jobs = new Map()
   return db.jobs
}

const persist = async (db, { flush = false } = {}) => {
   db.requestWrite?.()
   if (flush) {
      // Job harus benar-benar tercatat sebelum kerja eksternal dimulai;
      // crash dalam jendela debounce tidak boleh menghilangkan catatan.
      try { await (db.flushNow?.() ?? db.flush?.()) }
      catch (error) { reportError('Job recovery persist', error) }
   }
}

export const createJob = async (db, {
   type, payload = {}, chatJid, sender,
   limitReserved = 0, limitResetDate = null,
   ttlMs, progressMessageKey = null, now = Date.now()
} = {}) => {
   if (typeof type !== 'string' || !type.trim()) throw new TypeError('Tipe job wajib diisi.')
   validateJobPayload(payload)
   const registered = handlers.get(type)
   const job = {
      id: randomUUID(),
      type,
      payload: JSON.parse(JSON.stringify(payload)),
      chatJid: typeof chatJid === 'string' ? chatJid : '',
      sender: typeof sender === 'string' ? sender : '',
      limitReserved: Number.isFinite(limitReserved) && limitReserved > 0 ? limitReserved : 0,
      limitResetDate: typeof limitResetDate === 'string' ? limitResetDate : null,
      status: 'running',
      attempts: 0,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + (Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : registered?.ttlMs ?? JOB_DEFAULT_TTL_MS),
      progressMessageKey: progressMessageKey && typeof progressMessageKey === 'object'
         ? { ...progressMessageKey } : null
   }
   jobsOf(db).set(job.id, job)
   claimed.add(job.id)
   await persist(db, { flush: true })
   return job
}

export const getJob = (db, id) => jobsOf(db).get(id) || null

export const listJobs = db => [...jobsOf(db).values()]
   .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))

export const updateJob = async (db, id, patch = {}, { flush = false } = {}) => {
   const job = jobsOf(db).get(id)
   if (!job) return null
   if (patch.payload !== undefined) {
      const payload = { ...job.payload, ...patch.payload }
      validateJobPayload(payload)
      job.payload = JSON.parse(JSON.stringify(payload))
   }
   if (patch.status !== undefined) job.status = patch.status
   if (patch.progressMessageKey !== undefined)
      job.progressMessageKey = patch.progressMessageKey ? { ...patch.progressMessageKey } : null
   if (patch.expiresAt !== undefined) job.expiresAt = patch.expiresAt
   job.updatedAt = Date.now()
   await persist(db, { flush })
   return job
}

// Job selesai/dibatalkan dalam proses yang sama: hapus catatan tanpa
// refund/notifikasi (pemanggil yang menangani refund-nya sendiri).
export const completeJob = async (db, id) => {
   const existed = jobsOf(db).delete(id)
   claimed.delete(id)
   if (existed) await persist(db)
   return existed
}

// Lepas klaim proses ini tanpa menghapus job (mis. socket terputus dan
// sesi in-memory dibuang): koneksi berikutnya boleh memulihkannya.
export const releaseJob = id => { claimed.delete(id) }
export const isJobClaimed = id => claimed.has(id)

// Refund limit yang direservasi job. Reset harian sejak reservasi sudah
// memulihkan jatah penuh, jadi refund hanya bila tanggal reset sama
// (atau tidak tercatat).
export const refundJobLimit = (db, job) => {
   const amount = Number(job?.limitReserved) || 0
   if (amount <= 0 || !job.sender) return false
   const user = db.getUser?.(job.sender)
   if (!user || typeof user !== 'object') return false
   if (job.limitResetDate && user.limitResetDate && user.limitResetDate !== job.limitResetDate)
      return false
   user.limit = (Number.isFinite(user.limit) ? user.limit : 0) + amount
   db.requestWrite?.()
   return true
}

const notify = async (sock, job, text) => {
   if (!sock || !job.chatJid || !text) return
   try {
      if (typeof sock.sendText === 'function') await sock.sendText(job.chatJid, text)
      else await sock.sendMessage(job.chatJid, { text })
   } catch (error) { reportError('Job recovery notify', error) }
}

// Akhiri job dengan kegagalan final: hapus catatan, refund, beri tahu.
export const failJob = async (db, job, { sock, message } = {}) => {
   jobsOf(db).delete(job.id)
   claimed.delete(job.id)
   const refunded = refundJobLimit(db, job)
   await persist(db, { flush: true })
   if (message)
      await notify(sock, job, message + (refunded ? ' Limit dikembalikan.' : ''))
   return { refunded }
}

export const cancelJob = async (db, id, { sock } = {}) => {
   const job = jobsOf(db).get(id) ||
      listJobs(db).find(candidate => candidate.id.startsWith(String(id || '')))
   if (!job) return null
   await failJob(db, job, {
      sock,
      message: `❌ Task ${handlers.get(job.type)?.label || job.type} dibatalkan owner.`
   })
   return job
}

// Pulihkan semua job yang belum diklaim proses ini. Aman dipanggil tiap
// koneksi terbuka: job yang sedang berjalan di proses sama dilewati.
// Handler menerima (job, ctx) dan bertanggung jawab mengirim hasil;
// job dihapus setelah handler selesai. Handler melempar = gagal final
// (notifikasi + refund), kecuali error.silent (handler sudah memberi
// tahu user sendiri) — refund tetap berjalan.
export const recoverJobs = async (ctx = {}) => {
   const { db, sock } = ctx
   if (!db) return { recovered: 0, failed: 0, skipped: 0 }
   const now = typeof ctx.now === 'function' ? ctx.now() : Date.now()
   const pending = listJobs(db).filter(job => !claimed.has(job.id))
   const summary = { recovered: 0, failed: 0, skipped: 0 }
   if (!pending.length) return summary
   console.log(`[Job recovery] ${pending.length} task terputus ditemukan, memulihkan…`)
   const processOne = async job => {
      if (claimed.has(job.id)) { summary.skipped++; return }
      const registered = handlers.get(job.type)
      const label = registered?.label || job.type
      if (job.expiresAt && now > job.expiresAt) {
         summary.failed++
         await failJob(db, job, {
            sock,
            message: `⏰ Task ${label} kamu terputus karena bot restart dan sudah melewati batas waktu pemulihan, jadi dibatalkan. Silakan ulangi perintahnya.`
         })
         return
      }
      if (!registered) {
         summary.failed++
         await failJob(db, job, {
            sock,
            message: `❌ Task ${label} kamu terputus karena bot restart dan tidak bisa dilanjutkan otomatis. Silakan ulangi perintahnya.`
         })
         return
      }
      if ((job.attempts || 0) >= registered.maxAttempts) {
         summary.failed++
         await failJob(db, job, {
            sock,
            message: `❌ Task ${label} kamu gagal dipulihkan setelah beberapa kali bot restart, jadi dibatalkan. Silakan ulangi perintahnya.`
         })
         return
      }
      claimed.add(job.id)
      job.attempts = (job.attempts || 0) + 1
      job.status = 'running'
      job.updatedAt = now
      // Attempts tercatat sebelum handler jalan: crash di dalam handler
      // tidak membuat pemulihan berputar selamanya.
      await persist(db, { flush: true })
      try {
         const result = await registered.handler(job, { ...ctx, updateJob: patch => updateJob(db, job.id, patch) })
         // Handler boleh mengembalikan { keepJob: true } bila task kembali
         // menjadi sesi hidup (mis. amrender menunggu media): catatan job
         // tetap ada dan sesi itu yang menghapusnya saat selesai/batal.
         if (!result?.keepJob) await completeJob(db, job.id)
         summary.recovered++
      } catch (error) {
         summary.failed++
         if (!error?.silent) reportError(`Job recovery ${job.type}`, error)
         await failJob(db, job, {
            sock,
            message: error?.silent ? null
               : `❌ Task ${label} kamu terputus karena bot restart dan gagal dilanjutkan${error?.message ? `: ${error.message}` : ''}. Silakan ulangi perintahnya.`
         })
      } finally {
         claimed.delete(job.id)
      }
   }
   // Beberapa job sekaligus (render/download lama tidak saling menahan),
   // tapi terbatas agar panel kecil tidak kewalahan setelah restart.
   const queue = [...pending]
   await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length) await processOne(queue.shift())
   }))
   console.log(`[Job recovery] Selesai: ${summary.recovered} dipulihkan, ${summary.failed} gagal/dibatalkan.`)
   return summary
}

// Hanya untuk test: kosongkan registry/klaim antar kasus.
export const _resetJobRecoveryForTests = () => {
   handlers.clear()
   claimed.clear()
}
