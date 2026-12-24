import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fetchBuffer, downloadLimit } from '../http.js'
import { createMediaRunner } from '../media-process.js'
import { assertAllowedFilePath } from '../file-guard.js'
import { positiveInt } from '../runtime.js'

const runner = createMediaRunner({
   concurrency: positiveInt(global.ffmpegConcurrency, 1, 4),
   maxPending: positiveInt(global.mediaQueueLimit, 8),
   timeoutMs: positiveInt(global.ffmpegTimeout, 60000)
})
const tempDirectory = () => path.resolve(process.cwd(), global.temporaryFolder || 'temp')
const randomFile = async (ext = 'jpg') => {
   const directory = tempDirectory()
   await fs.mkdir(directory, { recursive: true })
   return path.join(directory, `roccky-banner-${crypto.randomUUID()}.${ext}`)
}

async function getInput(input) {
   if (Buffer.isBuffer(input)) {
      const file = await randomFile()
      await fs.writeFile(file, input, { flag: 'wx', mode: 0o600 })
      return { file, owned: true }
   }
   if (typeof input === 'string' && /^https?:\/\//i.test(input)) {
      // Bounded transport: public URL + validated redirects, capped at the
      // configured download limit instead of buffering an unbounded body.
      const { buffer } = await fetchBuffer(input, { maxBytes: downloadLimit(), timeoutMs: 30000 })
      const file = await randomFile()
      await fs.writeFile(file, buffer, { flag: 'wx', mode: 0o600 })
      return { file, owned: true }
   }
   // Local paths are confined to media/temp; never an arbitrary file.
   return { file: await assertAllowedFilePath(input), owned: false }
}

export const toBannerBuffer = async (input) => {
   const { file: inputPath, owned } = await getInput(input)
   const outputPath = await randomFile('jpg')
   try {
      // Spawn-array media runner: no shell, so paths cannot inject commands.
      await runner.run('ffmpeg', [
         '-y', '-loglevel', 'error', '-nostdin',
         '-i', inputPath,
         '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black',
         '-q:v', '4', '-preset', 'veryfast',
         outputPath
      ])
      return await fs.readFile(outputPath)
   } finally {
      await fs.unlink(outputPath).catch(() => {})
      if (owned) await fs.unlink(inputPath).catch(() => {})
   }
}
