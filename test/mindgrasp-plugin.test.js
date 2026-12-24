import test from 'node:test'
import assert from 'node:assert/strict'
import plugin, {
   MINDGRASP_COMMAND_TOOLS, MINDGRASP_VISIBLE_COMMANDS, MINDGRASP_HIDDEN_COMMANDS,
   MINDGRASP_TOOLS, parseMindgraspArgs, formatMindgraspResult, splitMindgraspMessage,
   mindgraspMenuText, mindgraspUsage
} from '../plugins/ai/mindgrasp.js'

const message = (overrides = {}) => {
   const replies = [], reactions = []
   return {
      chat: 'test@g.us', sender: 'sender@s.whatsapp.net', replies, reactions,
      async reply(text) { replies.push(text) },
      async react(value) { reactions.push(value) },
      ...overrides
   }
}
const run = (m, context = {}) => plugin.run(m, { sock: {}, text: '', command: 'mindgrasp', isPrefix: '.', ...context })

test('Mindgrasp plugin metadata and command routing are complete and unique', () => {
   assert.equal(plugin.category, 'ai')
   assert.equal(plugin.limit, 1)
   assert.deepEqual(plugin.command, MINDGRASP_VISIBLE_COMMANDS)
   assert.deepEqual(plugin.hidden, MINDGRASP_HIDDEN_COMMANDS)
   const all = [...plugin.command, ...plugin.hidden]
   assert.equal(new Set(all).size, all.length)
   assert.deepEqual(new Set(Object.keys(MINDGRASP_COMMAND_TOOLS)), new Set(all))
   assert.equal(MINDGRASP_COMMAND_TOOLS.mindgrasp, 'menu')
   // Every tool is reachable from a visible command and has menu metadata.
   const visibleTools = new Set(plugin.command.map(name => MINDGRASP_COMMAND_TOOLS[name]))
   for (const [tool, meta] of Object.entries(MINDGRASP_TOOLS)) {
      assert.ok(visibleTools.has(tool), tool)
      assert.equal(MINDGRASP_COMMAND_TOOLS[meta.command], tool)
      assert.ok(meta.title && meta.label && meta.example, tool)
   }
   assert.equal(Object.keys(MINDGRASP_TOOLS).length, 15)
})

test('parseMindgraspArgs extracts --lang/--jumlah and validates them', () => {
   assert.deepEqual(parseMindgraspArgs('halo dunia'), { input: 'halo dunia', language: 'id' })
   assert.deepEqual(parseMindgraspArgs('https://contoh.com/a --lang en'), { input: 'https://contoh.com/a', language: 'en' })
   assert.deepEqual(parseMindgraspArgs('--lang=en-US materi --jumlah 10'), { input: 'materi', language: 'en-us', quantity: 10 })
   assert.deepEqual(parseMindgraspArgs('materi --jumlah=20'), { input: 'materi', language: 'id', quantity: 20 })
   assert.throws(() => parseMindgraspArgs('materi --lang'), /--lang butuh kode bahasa/)
   assert.throws(() => parseMindgraspArgs('materi --lang english!'), /tidak valid/)
   assert.throws(() => parseMindgraspArgs('materi --jumlah 0'), /1–20/)
   assert.throws(() => parseMindgraspArgs('materi --jumlah 21'), /1–20/)
   assert.throws(() => parseMindgraspArgs('materi --jumlah banyak'), /1–20/)
})

test('formatMindgraspResult renders each result shape and rejects empty results', () => {
   const summary = formatMindgraspResult('summarize', { summary: 'Isi ringkas.', transcript: 'Transkrip penuh.', videoTitle: 'Video A', videoDuration: '10:00' })
   assert.match(summary, /Ringkasan/)
   assert.match(summary, /Video A/)
   assert.match(summary, /Isi ringkas\./)
   const transcript = formatMindgraspResult('transcribeYoutube', { transcript: 'Halo semua.', summary: 'Sapaan.', videoTitle: 'Video B' })
   assert.match(transcript, /\*Transkrip:\*\nHalo semua\./)
   assert.match(transcript, /Video B/)
   const notes = formatMindgraspResult('notes', { sections: [{ id: 1, content: 'Poin satu.' }, { id: 2, content: 'Poin dua.' }], text: '' })
   assert.match(notes, /\*Bagian 1\*\nPoin satu\./)
   assert.match(notes, /\*Bagian 2\*\nPoin dua\./)
   assert.match(formatMindgraspResult('notes', { sections: [], text: 'Catatan polos.' }), /Catatan polos\./)
   const cards = formatMindgraspResult('flashcards', { cards: [{ question: 'Apa itu fotosintesis?', answer: 'Proses membuat makanan.', subjects: ['Biologi'] }] })
   assert.match(cards, /1\. ❓ Apa itu fotosintesis\?/)
   assert.match(cards, /💡 Proses membuat makanan\./)
   assert.match(cards, /Biologi/)
   assert.match(formatMindgraspResult('paraphrase', { content: 'Hasil parafrase.' }), /Hasil parafrase\./)
   for (const [tool, result] of [
      ['summarize', { summary: '', transcript: '' }],
      ['notes', { sections: [], text: ' ' }],
      ['flashcards', { cards: [] }],
      ['quiz', { name: 'Kuis', questions: [] }],
      ['essayWriter', { content: '' }],
      ['mathSolver', null],
      ['mathSolver', 'teks']
   ]) assert.equal(formatMindgraspResult(tool, result), '', tool)
})

test('quiz formatting keeps the answer key separate and maps correctOptionId', () => {
   const formatted = formatMindgraspResult('quiz', {
      name: 'Tata Surya',
      questions: [
         {
            text: 'Planet terdekat dari Matahari?', type: 'multiple_choice',
            options: [{ id: 'a1', text: 'Venus' }, { id: 'b2', label: 'Merkurius' }],
            correctOptionId: 'b2', explanation: 'Merkurius paling dekat.', subjects: ['Astronomi']
         },
         {
            text: 'Planet terbesar?', options: ['Mars', 'Jupiter'],
            correctAnswer: 'Jupiter', explanation: ''
         },
         {
            text: 'Pilih planet berbatu.', options: ['Bumi', 'Neptunus', 'Mars'],
            correctAnswers: ['Bumi', 'Mars']
         }
      ]
   })
   const [questionsPart, keyPart] = formatted.split('🔑 *KUNCI JAWABAN & PENJELASAN*')
   assert.match(questionsPart, /Kuis — Tata Surya/)
   assert.match(questionsPart, /\*1\.\* Planet terdekat dari Matahari\?\nA\. Venus\nB\. Merkurius/)
   assert.doesNotMatch(questionsPart, /Merkurius paling dekat/)
   assert.match(keyPart, /\*1\.\* B\. Merkurius\nMerkurius paling dekat\./)
   assert.match(keyPart, /\*2\.\* Jupiter/)
   assert.match(keyPart, /\*3\.\* Bumi; Mars/)
   // practiceTest/questionGenerator may also return the quiz shape.
   assert.match(formatMindgraspResult('practiceTest', { questions: [{ text: 'Q?', options: ['X'], correctAnswer: 'X' }] }), /Tes Latihan/)
   assert.match(formatMindgraspResult('questionGenerator', { content: 'Soal esai...' }), /Soal esai/)
})

test('splitMindgraspMessage splits long text without losing content', () => {
   assert.deepEqual(splitMindgraspMessage('pendek'), ['pendek'])
   const paragraphs = Array.from({ length: 30 }, (_, i) => `Paragraf ${i} ${'kata '.repeat(60)}selesai${i}.`)
   const text = paragraphs.join('\n\n')
   const chunks = splitMindgraspMessage(text)
   assert.ok(chunks.length > 1)
   chunks.forEach((chunk, i) => {
      assert.ok(chunk.length <= 3500, `chunk ${i} is ${chunk.length}`)
      assert.ok(chunk.startsWith(`📄 *Bagian ${i + 1}/${chunks.length}*`))
   })
   const joined = chunks.map(chunk => chunk.replace(/^📄 \*Bagian \d+\/\d+\*\n\n/, '')).join('\n\n')
   for (let i = 0; i < 30; i++) assert.ok(joined.includes(`selesai${i}.`), `paragraph ${i}`)
   // A single very long line is hard-split, not truncated.
   const longLine = 'x'.repeat(9000)
   const hardChunks = splitMindgraspMessage(longLine)
   assert.equal(hardChunks.map(chunk => chunk.replace(/^📄 \*Bagian \d+\/\d+\*\n\n/, '')).join('').length, 9000)
})

test('.mindgrasp shows an interactive list with a complete text fallback', async () => {
   const m = message(), lists = []
   await run(m, { sock: { async sendList(...args) { lists.push(args) } } })
   assert.equal(lists.length, 1)
   const [chat, options] = lists[0]
   assert.equal(chat, m.chat)
   const rows = options.sections.flatMap(section => section.rows)
   assert.equal(rows.length, 15)
   assert.ok(rows.every(row => row.id.startsWith('.') && row.description))
   for (const command of MINDGRASP_VISIBLE_COMMANDS.slice(1))
      assert.ok(options.fallbackText.includes(`.${command}`), command)
   assert.match(options.fallbackText, /dikirim ke Mindgrasp/)
   assert.match(options.fallbackText, /2x per tool per 24 jam/)
   assert.match(options.fallbackText, /bukan pengecekan ke database/)
   assert.equal(m.replies.length, 0)

   // Missing or failing sendList falls back to a plain reply.
   const noList = message()
   await run(noList, { sock: {} })
   assert.equal(noList.replies[0], mindgraspMenuText('.'))
   const failing = message()
   await run(failing, { sock: { async sendList() { throw new Error('nope') } } })
   assert.equal(failing.replies[0], mindgraspMenuText('.'))

   // .mindgrasp <command> shows that tool's usage.
   const usage = message()
   await run(usage, { text: 'ringkas' })
   assert.match(usage.replies[0], /\.ringkas https:/)
})

test('tool commands without input reply usage and never reach the scraper', async () => {
   for (const command of MINDGRASP_VISIBLE_COMMANDS.slice(1)) {
      const m = message()
      await run(m, { command })
      assert.equal(m.replies.length, 1, command)
      assert.match(m.replies[0], new RegExp(`Contoh: \\.${command} `), command)
      assert.match(m.replies[0], /--lang/, command)
      assert.deepEqual(m.reactions, [], command)
   }
   assert.match(mindgraspUsage('quiz', '.'), /--jumlah 10/)
   assert.match(mindgraspUsage('summarize', '.'), /file-nya yang diproses/)
   assert.match(mindgraspUsage('transcribeYoutube', '.'), /Hanya menerima URL YouTube/)
   assert.match(mindgraspUsage('plagiarismReview', '.'), /bukan pengecekan ke database/)
})

test('transcribe and unsupported files are rejected before any provider call', async () => {
   const badUrl = message()
   await run(badUrl, { command: 'transkripyt', text: 'https://vimeo.com/12345' })
   assert.match(badUrl.replies[0], /hanya menerima URL YouTube/)

   const quotedFile = {
      url: 'https://example.invalid/file', directPath: '/file', mimetype: 'application/pdf',
      fileName: 'materi.pdf', body: '', async download() { throw new Error('must not download') }
   }
   const transcribeFile = message({ quoted: quotedFile })
   await run(transcribeFile, { command: 'transkripyt' })
   assert.match(transcribeFile.replies[0], /hanya menerima URL YouTube, bukan file/)

   const unsupported = message({
      quoted: { ...quotedFile, mimetype: 'application/zip', fileName: 'arsip.zip' }
   })
   await run(unsupported, { command: 'ringkas' })
   assert.match(unsupported.replies[0], /Jenis file tidak didukung/)

   const oversized = message({
      quoted: { ...quotedFile, fileLength: 21 * 1024 * 1024 }
   })
   await run(oversized, { command: 'ringkas', text: 'ringkas file ini' })
   assert.match(oversized.replies[0], /File terlalu besar/)
})
