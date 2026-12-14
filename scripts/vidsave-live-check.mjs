import { downloadVidSave, parseVidSave } from '../lib/scrapers/vidsave.js'

try {
   const url = process.env.YOUTUBE_URL || process.argv[2] || 'https://youtu.be/tt9U3MjpTm0'
   const parsed = await parseVidSave(url)

   console.log(`VidSave metadata: ${parsed.metadata.title}`)
   console.log(`Video qualities: ${parsed.available_qualities.video.join(', ') || '(none)'}`)
   console.log(`Audio qualities: ${parsed.available_qualities.audio.join(', ') || '(none)'}`)

   let tested = 0
   for (const type of ['video', 'audio']) {
      const qualities = parsed.available_qualities[type]
      if (!qualities.length) {
         console.log(`No ${type} resources were advertised for this video.`)
         continue
      }

      const result = await downloadVidSave(parsed, { type, quality: 'auto' })
      const downloadUrl = new URL(result.data.download.download_url)
      console.log(`Prepared ${type}: ${result.data.selected_resource.quality} from ${downloadUrl.hostname}`)
      tested += 1
   }

   if (!tested) throw new Error('VidSave returned no downloadable audio or video resources.')
   console.log('VidSave live integration check passed (download links prepared; media payloads were not fetched).')
} catch (error) {
   const detail = `${error?.name || 'Error'}: ${error?.message || String(error)}`.slice(0, 1000)
   console.error(detail)
   const annotation = detail.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A').replaceAll(':', '%3A').replaceAll(',', '%2C')
   console.error(`::error title=VidSave live check::${annotation}`)
   process.exitCode = 1
}
