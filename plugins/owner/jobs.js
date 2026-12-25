// plugins/owner/jobs.js — .jobs: lihat/batalkan task persisten yang
// menunggu pemulihan lintas restart (lib/job-recovery.js).
import { cancelJob, isJobClaimed, listJobs } from '../../lib/job-recovery.js'

export default {
   command: 'jobs',
   category: 'owner',
   owner: true,
   limit: false,
   async run(m, { sock, db, isPrefix = '.', text = '' }) {
      const prefix = isPrefix || '.'
      const [sub = '', id = ''] = String(text || '').trim().split(/\s+/)
      if (['batal', 'cancel'].includes(sub.toLowerCase())) {
         if (!id) return m.reply(`👉🏻 *Contoh*: ${prefix}jobs batal <id job>`)
         const job = await cancelJob(db, id, { sock })
         if (!job) return m.reply('❌ Job tidak ditemukan.')
         return m.reply(`✅ Job ${job.type} (${job.id.slice(0, 8)}) dibatalkan dan limit pengirim direfund bila ada. Catatan: task yang sedang berjalan di proses ini tidak dihentikan, hanya catatan pemulihannya yang dihapus.`)
      }
      const jobs = listJobs(db)
      if (!jobs.length) return m.reply('✅ Tidak ada task persisten yang menunggu pemulihan.')
      const lines = jobs.slice(0, 30).map(job => {
         const ageMinutes = Math.max(0, Math.round((Date.now() - (job.createdAt || 0)) / 60000))
         return `• ${job.id.slice(0, 8)} ${job.type} — ${isJobClaimed(job.id) ? 'berjalan di proses ini' : 'menunggu pemulihan'}, attempts ${job.attempts || 0}, umur ${ageMinutes} menit, chat ${job.chatJid}`
      })
      return m.reply([
         `🧾 *Task persisten (${jobs.length})*`,
         ...lines,
         jobs.length > 30 ? `…dan ${jobs.length - 30} lainnya` : null,
         '',
         `Batalkan: ${prefix}jobs batal <id>`
      ].filter(Boolean).join('\n'))
   }
}
