import { randomBytes, randomUUID, randomInt } from 'node:crypto'
import { FONT_MAPS, MENTION_REGEX, WHATSAPP_URL_REGEX } from '../constants.js'

export const toArray = value => value == null ? [] : Array.isArray(value) ? value : [value]
export const isEmptyObject = value => !value || Object.keys(value).length === 0
export const createFileName = () => randomUUID()
export const randomHex = () => '#' + randomBytes(3).toString('hex')
export const toTitleCase = (value = '') => String(value).replace(/\b\w/g, char => char.toUpperCase())
export const parseMentions = (text = '') => [...new Set([...String(text).matchAll(new RegExp(MENTION_REGEX))].map(match => match[1] + '@s.whatsapp.net'))]
// Messages may contain a URL alongside other text (moderation depends on this).
export const isURL = (value = '') => /https?:\/\/[^\s]+/i.test(String(value))
export const isWhatsAppURL = (value = '') => WHATSAPP_URL_REGEX.test(String(value))
export const formatNumber = (value = 0) => Number(value).toLocaleString('en-US')
export const formatSize = (value = 0) => {
   const bytes = Math.max(0, Number(value) || 0)
   const unit = Math.min(4, Math.floor(Math.log(bytes || 1) / Math.log(1024)))
   return `${Number((bytes / 1024 ** unit).toFixed(2))} ${['B', 'KB', 'MB', 'GB', 'TB'][unit]}`
}
export const toTime = (value = 0) => {
   let seconds = Math.max(0, Math.floor(Number(value) / 1000) || 0)
   const parts = []
   for (const [unit, size] of [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]]) {
      const count = Math.floor(seconds / size)
      if (count) parts.push(`${count}${unit}`)
      seconds %= size
   }
   return parts.join(' ') || '0s'
}
export const style = (value = '', variant = 0) => Array.from(String(value), char => FONT_MAPS[variant]?.[char] || char).join('')
export const medal = index => ['🥇', '🥈', '🥉'][index] || `${index + 1}.`
export const randomInteger = (min, max) => randomInt(Math.ceil(min), Math.floor(max) + 1)
export const randomValue = values => values?.length ? values[randomInteger(0, values.length - 1)] : undefined
export const shuffleArray = values => {
   const result = [...values]
   for (let i = result.length - 1; i > 0; i--) {
      const j = randomInteger(0, i)
      ;[result[i], result[j]] = [result[j], result[i]]
   }
   return result
}

// Fill missing defaults without dropping plugin-owned fields or sharing mutable
// arrays/objects between database records. Recurse only into plain objects.
export const applySchema = (target, schema) => {
   for (const [key, value] of Object.entries(schema)) {
      if (!Object.hasOwn(target, key) || target[key] === undefined) target[key] = structuredClone(value)
      else if (Array.isArray(value)) {
         // A mistyped field (e.g. partner as a string) must not survive:
         // includes() on a string is a substring search, not membership.
         if (!Array.isArray(target[key])) target[key] = structuredClone(value)
      }
      else if (value && Object.getPrototypeOf(value) === Object.prototype) {
         if (!target[key] || Object.getPrototypeOf(target[key]) !== Object.prototype) target[key] = structuredClone(value)
         else applySchema(target[key], value)
      }
      else if (value !== null && typeof value !== 'object' && typeof target[key] !== typeof value)
         target[key] = structuredClone(value)
   }
   return target
}

export const levenshtein = (left = '', right = '', maxDistance = Infinity) => {
   if (Math.abs(left.length - right.length) > maxDistance) return maxDistance + 1
   let previous = Array.from({ length: right.length + 1 }, (_, i) => i)
   for (let i = 1; i <= left.length; i++) {
      const current = [i]
      for (let j = 1; j <= right.length; j++)
         current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1))
      previous = current
   }
   return previous[right.length]
}

export const isMimeImage = (mime) =>
  typeof mime === 'string' && mime.startsWith('image')

export const isMimeVideo = (mime) =>
  typeof mime === 'string' && mime.startsWith('video')

export const isMimeGif = (mime) =>
  typeof mime === 'string' && mime.endsWith('gif')

export const isMimeWebP = (mime) =>
  typeof mime === 'string' && mime.endsWith('webp')

export const isMimeAudio = (mime) =>
  typeof mime === 'string' && mime.startsWith('audio')
