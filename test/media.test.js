import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import '../config.js'

const { default: loadFunc, Func } = await import('#func')
await loadFunc()

test('local image, sticker, audio, and probe helpers remain usable after consolidation', async t => {
   const directory = await mkdtemp(join(tmpdir(), 'roccky-media-'))
   const previous = global.temporaryFolder
   global.temporaryFolder = relative(process.cwd(), directory)
   t.after(async () => { global.temporaryFolder = previous; await rm(directory, { recursive: true, force: true }) })
   const source = resolve('media/Image/profile.jpg')
   const thumbnail = await Func.resizeImage(await readFile(source), 32)
   assert.equal(thumbnail.subarray(0, 2).toString('hex'), 'ffd8')
   const sticker = await Func.createSticker(source, { stickerPackName: 'Test Pack' })
   assert.equal(sticker.subarray(0, 4).toString(), 'RIFF')
   assert.ok(sticker.includes(Buffer.from('Test Pack')))
   const audio = join(directory, 'tone.wav')
   const generated = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', audio], { encoding: 'utf8' })
   assert.equal(generated.status, 0, generated.error?.message || generated.stderr)
   const ptt = await Func.toPTT(audio)
   assert.equal((await readFile(ptt)).subarray(0, 4).toString(), 'OggS')
   const inspected = await Func.probeMedia(ptt)
   assert.equal(inspected.streams[0].codec_type, 'audio')
   assert.ok(Number(inspected.format.duration) > 0)
})
