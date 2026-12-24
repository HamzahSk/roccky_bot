import { setAiGatewayOverrides } from './ai-gateway.js'

// Owner runtime settings: a whitelist of config.js globals the owner may
// override from WhatsApp chat. Overrides persist in the database setting
// (`setting.configOverrides`, plus `setting.aiGateway` for the AI gateway
// model/endpoint/apiType) and are applied on top of config.js at startup
// (socket.js, right after the database is read) and immediately when a
// command changes them. config.js on disk is never rewritten; resetting an
// override restores the config.js value captured as the baseline.
//
// Secrets and access-widening values are deliberately NOT whitelisted:
// apiKey/googleApiKey/apiSecret, ownerNumber/botNumber, folder/file paths,
// databaseUrl, and allowedFileRoots can only change in local config.js.

const EVALUATE_CHARACTERS = new Set(['=>', '~>', '>', '$', '%'])

const stringField = (label, maxLength, extra = {}) => ({ label, type: 'string', maxLength, ...extra })
const intField = (label, min, max, extra = {}) => ({ label, type: 'int', min, max, ...extra })

export const CONFIG_WHITELIST = Object.freeze({
   botName: stringField('Nama bot', 64),
   footer: stringField('Footer pesan', 128),
   ownerName: stringField('Nama owner', 64, { restart: 'kartu kontak owner (vCard) baru berubah setelah restart' }),
   defaultLimit: intField('Limit harian default', 1, 10000),
   stickerPackName: stringField('Nama paket stiker', 128),
   stickerPackPublisher: stringField('Publisher stiker', 128),
   botGroupUrl: { label: 'URL grup utama', type: 'url', maxLength: 512 },
   localTimezone: { label: 'Zona waktu', type: 'timezone', maxLength: 64, restart: 'sebagian format tanggal baru berubah setelah restart' },
   maxDownloadBytes: intField('Batas unduhan (byte)', 1024 * 1024, 2 * 1024 * 1024 * 1024),
   pluginTimeoutMs: intField('Timeout handler plugin (ms)', 1000, 900000),
   messageTaskTimeoutMs: intField('Timeout antrean pesan (ms)', 1000, 900000, { restart: 'antrean pesan dibuat saat startup; perlu restart' }),
   groupMetadataTtlMs: intField('TTL metadata grup (ms)', 1000, 3600000),
   requestTimeout: intField('Timeout request (ms)', 1000, 600000),
   ffmpegTimeout: intField('Timeout ffmpeg (ms)', 1000, 600000, { restart: 'sebagian proses media baru berubah setelah restart' }),
   maxNSFWScore: { label: 'Skor NSFW maksimum', type: 'number', min: 0, max: 1 },
   commandPrefix: { label: 'Prefix perintah default', type: 'prefix', maxLength: 4 }
})

export const isConfigKeyAllowed = key => Object.hasOwn(CONFIG_WHITELIST, key)

const invalid = message => { throw new Error(message) }

// Validates a raw chat value for a whitelisted key and returns the typed
// value to store/apply. Throws Error with an owner-facing message.
export const validateConfigValue = (key, raw) => {
   const field = CONFIG_WHITELIST[key]
   if (!field) invalid(`Key "${key}" tidak boleh diatur lewat chat. Lihat daftar dengan command setting.`)
   const text = typeof raw === 'string' ? raw.trim() : ''
   if (field.type === 'int' || field.type === 'number') {
      const value = Number(text)
      if (!text || !Number.isFinite(value) || (field.type === 'int' && !Number.isSafeInteger(value)) || value < field.min || value > field.max)
         invalid(`${key} harus berupa ${field.type === 'int' ? 'bilangan bulat' : 'angka'} ${field.min}-${field.max}.`)
      return value
   }
   if (field.type === 'prefix') {
      if (Array.from(text).length !== 1 || text.includes('\u200D') || text.includes('\uFE0F') || EVALUATE_CHARACTERS.has(text) || /\s/.test(text))
         invalid('commandPrefix harus satu karakter/emoji dan bukan karakter evaluasi (>, $, %, ~>).')
      return text
   }
   if (text.length > field.maxLength)
      invalid(`${key} maksimal ${field.maxLength} karakter.`)
   if (/[\u0000-\u001f\u007f]/.test(text))
      invalid(`${key} tidak boleh mengandung karakter kontrol.`)
   if (field.type === 'url') {
      if (!text) return ''
      let url
      try { url = new URL(text) } catch { invalid(`${key} harus URL https yang valid, atau kosong untuk menonaktifkan.`) }
      if (url.protocol !== 'https:' || url.username || url.password)
         invalid(`${key} harus URL https tanpa kredensial, atau kosong untuk menonaktifkan.`)
      return text
   }
   if (field.type === 'timezone') {
      try { new Intl.DateTimeFormat('en-US', { timeZone: text }) }
      catch { invalid(`${key} harus nama zona waktu IANA yang valid, mis. Asia/Jakarta.`) }
      return text
   }
   if (!text) invalid(`${key} tidak boleh kosong.`)
   return text
}

// config.js values captured before any override is applied, so reset can
// restore them. Captured lazily per key as well (command path in tests).
let baseline = null
const captureBaseline = () => {
   baseline ??= {}
   for (const key of Object.keys(CONFIG_WHITELIST))
      if (!(key in baseline)) baseline[key] = globalThis[key]
   return baseline
}

const ensureSettingShape = setting => {
   if (!setting.aiGateway || typeof setting.aiGateway !== 'object' || Array.isArray(setting.aiGateway)) setting.aiGateway = {}
   if (!setting.configOverrides || typeof setting.configOverrides !== 'object' || Array.isArray(setting.configOverrides)) setting.configOverrides = {}
   return setting
}

// Legacy migration: the old Gemini-era `setting.botModel` becomes the AI
// gateway model override (only when no override exists yet), then the old
// field is removed so it cannot drift from the effective model again.
export const migrateLegacyBotModel = setting => {
   ensureSettingShape(setting)
   const legacy = typeof setting.botModel === 'string' ? setting.botModel.trim() : ''
   let migrated = false
   if (legacy && !setting.aiGateway.model) {
      setting.aiGateway.model = legacy
      migrated = true
   }
   if ('botModel' in setting) delete setting.botModel
   return migrated
}

// Applies every persisted override: AI gateway fields into the gateway
// registry, whitelisted globals onto globalThis. Invalid stored values are
// skipped (config.js value stays) instead of breaking startup.
export const applyOwnerSettings = setting => {
   ensureSettingShape(setting)
   const migrated = migrateLegacyBotModel(setting)
   captureBaseline()
   setAiGatewayOverrides(setting.aiGateway)
   const applied = [], skipped = []
   for (const [key, value] of Object.entries(setting.configOverrides)) {
      try {
         globalThis[key] = validateConfigValue(key, typeof value === 'string' ? value : String(value))
         applied.push(key)
      } catch { skipped.push(key) }
   }
   return { migrated, applied, skipped }
}

export const setConfigOverride = (setting, key, raw) => {
   ensureSettingShape(setting)
   const value = validateConfigValue(key, raw)
   captureBaseline()
   setting.configOverrides[key] = value
   globalThis[key] = value
   return { key, value, restart: CONFIG_WHITELIST[key].restart || null }
}

export const resetConfigOverride = (setting, key) => {
   ensureSettingShape(setting)
   if (!isConfigKeyAllowed(key)) invalid(`Key "${key}" tidak boleh diatur lewat chat. Lihat daftar dengan command setting.`)
   const had = key in setting.configOverrides
   delete setting.configOverrides[key]
   if (baseline && key in baseline) globalThis[key] = baseline[key]
   return { key, had, value: globalThis[key] }
}

// Sets/resets one AI gateway override field and re-registers the registry
// so the very next AI call uses it. Validation happens in the caller via
// lib/ai-gateway.js validators; apiKey is rejected here unconditionally.
export const setAiGatewayOverride = (setting, field, value) => {
   ensureSettingShape(setting)
   if (!['model', 'endpoint', 'apiType'].includes(field))
      invalid('Field AI gateway itu tidak bisa diatur lewat chat. apiKey hanya di config.js lokal.')
   if (value == null) delete setting.aiGateway[field]
   else setting.aiGateway[field] = value
   setAiGatewayOverrides(setting.aiGateway)
   return { ...setting.aiGateway }
}

export const resetAiGatewayOverrides = setting => {
   ensureSettingShape(setting)
   const had = Object.keys(setting.aiGateway).length > 0
   setting.aiGateway = {}
   setAiGatewayOverrides(setting.aiGateway)
   return had
}

const displayValue = value => {
   const text = value == null ? '' : String(value)
   return text.length > 80 ? `${text.slice(0, 77)}...` : text
}

// Rows for the `setting` list command: effective value + where it came from.
export const listConfigSettings = setting => {
   ensureSettingShape(setting)
   return Object.entries(CONFIG_WHITELIST).map(([key, field]) => ({
      key,
      label: field.label,
      value: displayValue(globalThis[key]),
      source: key in setting.configOverrides ? 'override command' : 'config.js',
      restart: field.restart || null
   }))
}

// Test seam: forget the captured config.js baseline.
export const _resetOwnerSettingsBaseline = () => { baseline = null }
