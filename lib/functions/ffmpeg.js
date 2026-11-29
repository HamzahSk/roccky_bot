import { spawn } from 'child_process'
import { once } from 'events'
import { join, resolve } from 'path'
import { writeFile, mkdir, unlink } from 'fs/promises'
import { createMediaRunner } from '../media-process.js'
import { positiveInt } from '../runtime.js'

import { BRAT_GIF_ARGS, FFMPEG_CONCAT_ARGS, IMAGE_TO_WEBP, VIDEO_TO_WEBP, AUDIO_TO_MPEG, AUDIO_TO_OPUS, STICKER_TO_IMAGE, STICKER_TO_VIDEO } from '../constants.js'

import { Func } from '#func'

const runner = createMediaRunner({ concurrency: positiveInt(global.ffmpegConcurrency, 1, 4), maxPending: positiveInt(global.mediaQueueLimit, 8), timeoutMs: positiveInt(global.ffmpegTimeout, 60000) })
export const FFmpegQueue = runner.queue
export const ffmpeg = async (inputPath, inputArgs = [], outputArgs = [], extension, stream = false) => {
   if (!/^[a-z0-9]+$/i.test(extension || '')) throw new TypeError('Valid media extension required')
   const directory = join(process.cwd(), global.temporaryFolder || 'temp')
   await mkdir(directory, { recursive: true })
   const filePath = join(directory, `${Func.createFileName()}.${extension}`)
   const threads = String(positiveInt(global.ffmpegThreads, 1, 4))
   const args = ['-y', '-loglevel', 'error', '-nostdin', '-threads', threads, ...inputArgs, '-i', inputPath, ...outputArgs, '-threads', threads,
      ...(stream ? ['-f', extension === 'opus' ? 'ogg' : extension, 'pipe:1'] : [filePath])]
   try {
      const output = await runner.run('ffmpeg', args, { stream })
      return stream ? output : filePath
   } catch (error) { await unlink(filePath).catch(() => {}); throw error }
}

export const bratVideoSticker = async (text = 'Hi', stream = false) => {
   const words = text.trim().split(/\s+/)
   if (words.length > 30 || text.length > 500) throw new RangeError('Brat animation is limited to 30 words / 500 characters')
   const files = []
   const directory = resolve(process.cwd(), global.temporaryFolder || 'temp')
   const listPath = join(directory, `${Func.createFileName()}.txt`)
   const cleanup = async () => { for (const file of [...files, listPath]) await unlink(file).catch(() => {}) }
   try {
      for (let index = 0; index < words.length; index++) files.push(await Func.persistToFile(`https://aqul-brat.hf.space/?text=${encodeURIComponent(words.slice(0, index + 1).join(' '))}`))
      const quote = file => resolve(file).replace(/'/g, "'\\''")
      await writeFile(listPath, files.map(file => `file '${quote(file)}'\nduration 0.4`).join('\n') + `\nfile '${quote(files.at(-1))}'\nduration 3\n`)
      const output = await Func.ffmpeg(listPath, FFMPEG_CONCAT_ARGS, BRAT_GIF_ARGS, 'gif', stream)
      if (stream) { output.once('close', () => { void cleanup() }); return output }
      await cleanup(); return output
   } catch (error) { await cleanup(); throw error }
}

export const imageToWebP = (media, stream = false) =>
   Func.ffmpeg(
      media,
      [],
      IMAGE_TO_WEBP,
      'webp',
      stream
   )

export const videoToWebP = (media, stream = false) =>
   Func.ffmpeg(
      media,
      [],
      VIDEO_TO_WEBP,
      'webp',
      stream
   )

const removeOwned = async files => {
   for (const file of files) await unlink(file).catch(() => {})
}

export const stickerToImage = async media => {
   const input = await Func.persistToFile(media)
   const owned = new Set(input === media ? [] : [input])
   let output
   try {
      output = await Func.ffmpeg(input, [], STICKER_TO_IMAGE, 'png')
      owned.add(output)
      return await Func.fetchAsBuffer(output)
   }
   finally { await removeOwned(owned) }
}

export const stickerToVideo = async media => {
   const input = await Func.persistToFile(media)
   const owned = new Set(input === media ? [] : [input])
   let output
   try {
      output = await Func.ffmpeg(input, [], STICKER_TO_VIDEO, 'mp4')
      owned.add(output)
      return await Func.fetchAsBuffer(output)
   }
   finally { await removeOwned(owned) }
}

export const probeMedia = file => new Promise((resolveProbe, rejectProbe) => {
   const proc = spawn('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration:stream=codec_type,duration,width,height',
      '-of', 'json', file
   ], { stdio: ['ignore', 'pipe', 'pipe'] })
   let stdout = '', stderr = '', settled = false
   const finish = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      error ? rejectProbe(error) : resolveProbe(result)
   }
   const timer = setTimeout(() => {
      proc.kill('SIGKILL')
      finish(Object.assign(new Error('Media probe timed out'), { code: 'MEDIA_PROBE_TIMEOUT' }))
   }, positiveInt(global.ffprobeTimeout, 10000))
   proc.stdout.on('data', chunk => { if (stdout.length < 64 * 1024) stdout += chunk.toString() })
   proc.stderr.on('data', chunk => { if (stderr.length < 2048) stderr += chunk.toString() })
   proc.once('error', error => finish(error.code === 'ENOENT' ? Object.assign(new Error('ffprobe is required for media validation'), { code: 'FFPROBE_UNAVAILABLE' }) : error))
   proc.once('close', code => {
      if (code !== 0) return finish(Object.assign(new Error('Unable to inspect media'), { code: 'MEDIA_PROBE_FAILED', cause: stderr.trim() }))
      try { finish(null, JSON.parse(stdout)) }
      catch (error) { finish(Object.assign(new Error('Invalid media probe result'), { code: 'MEDIA_PROBE_INVALID', cause: error })) }
   })
})

export const toAudio = (media, stream = false) =>
   Func.ffmpeg(
      media,
      [],
      AUDIO_TO_MPEG,
      'mp3',
      stream
   )

export const toPTT = (media, stream = false) =>
   Func.ffmpeg(
      media,
      [],
      AUDIO_TO_OPUS,
      'opus',
      stream
   )
   
export const videoToAudio = (media, stream = false) =>
   Func.ffmpeg(
      media,
      [],
      [
         '-vn',
         '-c:a', 'libmp3lame',
         '-b:a', '192k'
      ],
      'mp3',
      stream
   )
   

// Tambahkan fungsi ini untuk mengecek codec asli file
export const detectCodec = async file => {
   const proc = spawn('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'default=noprint_wrappers=1:nokey=1', file], { stdio: ['ignore', 'pipe', 'ignore'] })
   let output = ''
   const timer = setTimeout(() => proc.kill('SIGKILL'), 10000)
   proc.stdout.on('data', chunk => { if (output.length < 1024) output += chunk; else proc.kill('SIGKILL') })
   try { const [code] = await once(proc, 'close'); return code === 0 ? output.trim() : 'unknown' }
   catch { return 'unknown' }
   finally { clearTimeout(timer) }
}

// Fungsi utama untuk memproses Metadata Audio & Cover
export const toAudioAlbum = async (inputPath, opts = {}, stream = false) => {
   const { cover, title, artist, album, year, type = 'audio' } = opts
   let inputArgs = []
   let outputArgs = []

   const codec = await Func.detectCodec(inputPath)
   const isMP3 = codec === 'mp3'

   // Trik Mapping FFmpeg: Jika ada cover, jadikan cover sebagai input ke-0, dan raw audio sebagai input ke-1
   if (cover) {
      inputArgs.push('-i', cover)
      outputArgs.push('-map', '1:a', '-map', '0:v')
   } else {
      outputArgs.push('-map', '0:a')
   }

   if (type === 'ptt') {
      outputArgs.push('-c:a', 'libopus', '-b:a', '64k')
   } else {
      // INI YANG BIKIN CEPAT: Jika audio dari API sudah MP3, cukup "copy" tanpa render ulang
      outputArgs.push('-c:a', isMP3 ? 'copy' : 'libmp3lame')
      if (!isMP3) outputArgs.push('-b:a', '192k')
   }

   // Set ID3 Tags (Metadata)
   if (type !== 'ptt') {
      outputArgs.push(
         '-metadata', `title=${title || 'Unknown Title'}`,
         '-metadata', `artist=${artist || 'Unknown Artist'}`,
         '-metadata', `album=${album || 'ROCKYY Audio'}`,
         '-metadata', `date=${year || new Date().getFullYear()}`,
         '-id3v2_version', '3'
      )
   }

   // Embed Thumbnail Cover
   if (cover && type !== 'ptt') {
      outputArgs.push(
         '-c:v', 'mjpeg',
         '-metadata:s:v', 'title=Album cover',
         '-metadata:s:v', 'comment=Cover (front)',
         '-disposition:v', 'attached_pic'
      )
   }

   // Jalankan melalui Func.ffmpeg agar masuk ke dalam Queue
   return Func.ffmpeg(inputPath, inputArgs, outputArgs, type === 'ptt' ? 'opus' : 'mp3', stream)
}
