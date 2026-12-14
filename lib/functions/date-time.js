// lib/functions/datetime.js
import { Func } from '#func'

// Asumsikan localTimezone sudah didefinisikan di global/config
const localTimezone = global.localTimezone || 'Asia/Jakarta'

export const HourFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: localTimezone,
  hour: '2-digit',
  hour12: false
})

export const DateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: localTimezone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
})

export const getIndonesianTimezone = () => {
  if (localTimezone.endsWith('Jakarta')) return 'WIB'
  if (localTimezone.endsWith('Makassar')) return 'WIT'
  if (localTimezone.endsWith('Jayapura')) return 'WITA'
  return 'WIB'
}

let dateKeyTimezone, dateKeyFormatter
export const localDateKey = (now = Date.now()) => {
  const timeZone = global.localTimezone || 'Asia/Jakarta'
  if (dateKeyTimezone !== timeZone) {
    dateKeyFormatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    dateKeyTimezone = timeZone
  }
  const parts = Object.fromEntries(dateKeyFormatter.formatToParts(now).map(part => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

export const getNextMidnight = (now = Date.now()) => {
  const today = localDateKey(now)
  // Cari batas tanggal sebenarnya; aman terhadap zona host dan perubahan DST.
  let low = now, high = now + 48 * 60 * 60 * 1000
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2)
    if (localDateKey(middle) === today) low = middle
    else high = middle
  }
  return high - now
}

export const getNowInTZ = () =>
  new Date(new Date().toLocaleString('en-US', { timeZone: localTimezone }))

export const greeting = (now = Date.now()) => {
  const hour = Number(Func.HourFormatter.format(now))
  if (hour >= 4 && hour < 10) return 'Good Morning 🌄'
  if (hour >= 10 && hour < 15) return 'Good Afternoon ☀️'
  if (hour >= 15 && hour < 18) return 'Good Evening 🌆'
  return 'Good Night 🌙'
}

export const formatTime = (format = 'YYYY/MM/DD HH:mm:ss', now = Date.now()) => {
  const parts = Func.DateTimeFormatter.formatToParts(now)
  const map = {}
  for (const { type, value } of parts)
    if (type !== 'literal') map[type] = value
  const tokens = {
    YYYY: map.year,
    MM: map.month,
    DD: map.day,
    HH: map.hour,
    mm: map.minute,
    ss: map.second
  }
  return format.replace(/YYYY|MM|DD|HH|mm|ss/g, t => tokens[t])
}