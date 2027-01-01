export const CONSONANT_REGEX = /[bcdfghjklmnpqrstvwxyz]/g
export const FENCE_REGEX = /^```(\w+)?\s*$/
export const MENTION_REGEX = /@([0-9]{5,16}|0)/g
export const NEWSLETTER_URL_REGEX = /\/channel\/([a-zA-Z0-9]+)/
export const TABLE_SEPARATOR_REGEX = /^\s*\|?[\s:-]+(\|[\s:-]+)+\|?\s*$/
export const URL_EXTRACT_REGEX = /https?:\/\/[^\s]+?(?=[\s]|$)/
export const URL_REGEX = /^(https?:\/\/)[^\s]+$/i
export const WHATSAPP_URL_REGEX = /https?:\/\/(www\.)?(chat\.whatsapp\.com\/[A-Za-z0-9]+|whatsapp\.com\/channel\/[A-Za-z0-9]+|wa\.me\/(\d+|p\/[A-Za-z0-9]+|c\/[A-Za-z0-9]+)(\?[^\s]*)?)/i

export const SECOND = 1000
export const MINUTE = 60 * SECOND
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

export const INACTIVE_THRESHOLD = 7 * DAY
export const NOTIFY_THRESHOLD = 3 * DAY
export const TEMP_THRESHOLD = 10 * MINUTE

export const MAX_MESSAGES = 64

export const BOT = '@bot'
export const G_US = '@g.us'
export const LID = '@lid'
export const ME = 'ROCKYY'
export const S_WHATSAPP_NET = '@s.whatsapp.net'
export const STATUS_BROADCAST = 'status@broadcast'

export const FONT_SOURCE = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

export const OWNER_VCARD =
   'BEGIN:VCARD' +
   '\nVERSION:3.0' +
   `\nFN:${ownerName}` +
   '\nORG:Starfall Co. Ltd.;' +
   `\nTEL;type=CELL;type=VOICE;waid=${ownerNumber}:${ownerNumber}` +
   '\nEND:VCARD'

export const CATEGORY_DESCRIPTIONS = Object.freeze({
   'admin tools': 'Commands for managing group members, permissions, and moderation settings.',
   ai: 'AI-powered commands for intelligent replies, content generation, and smart interactions.',
   download: 'Commands for downloading media content from supported platforms.',
   explore: 'Discover and search for various content like apps, music, comics, and more.',
   games: 'Commands for playing mini-games.',
   group: 'Commands designed to enhance group interaction and engagement.',
   maker: 'Commands for generating images, stickers, and other creative content.',
   owner: 'Restricted commands for the bot owner manage and configure the main system.',
   partner: 'Restricted commands for the bot partner manage the system.',
   reaction: 'Anime reactions and interactions.',
   'sound effect': 'Commands for applying effects and processing audio.',
   tools: 'Utility commands for conversion, formatting, and other practical tasks.',
   'user info': 'Commands for viewing user profiles, status, statistics, and related information.',
   other: 'Commands that do not fit into the available categories.'
})

export const CATEGORY_EMOJIS = Object.freeze({
   'admin tools': '🧑‍🧒‍🧒',
   ai: '✨',
   download: '📥',
   explore: '🔍',
   games: '🎮',
   group: '👥',
   maker: '🎨',
   owner: '👑',
   reaction: '🎭',
   partner: '🎖️',
   'sound effect': '🔈',
   tools: '⚒️',
   'user info': '👤',
   other: '💭'
})

export const EMPTY_PARSED = Object.freeze({
   prefix: '',
   command: '',
   text: '',
   args: []
})

export const FAKE_QUOTE = Object.freeze({
   key: {
      remoteJid: '0@s.whatsapp.net',
      fromMe: false,
      participant: '0@s.whatsapp.net'
   },
   message: {
      newsletterAdminInviteMessage: {
         newsletterJid: '1@newsletter',
         newsletterName: botName,
         caption: '𝖵𝖾𝗋𝗂𝖿𝗂𝖾𝖽 𝖶𝗁𝖺𝗍𝗌𝖠𝗉𝗉 𝖠𝗎𝗍𝗈𝗆𝖺𝗍𝗂𝗈𝗇',
         inviteExpiration: 0
      }
   }
})

export const MORSE = Object.freeze({
   a: '•–', b: '–•••', c: '–•–•',
   d: '–••', e: '•', f: '••–•',
   g: '––•', h: '••••', i: '••',
   j: '•–––', k: '–•–', l: '•–••',
   m: '––', n: '–•', o: '–––',
   p: '•––•', q: '––•–', r: '•–•',
   s: '•••', t: '–', u: '••–',
   v: '•••–', w: '•––', x: '–••–',
   y: '–•––', z: '––••', '1': '•––––',
   '2': '••–––', '3': '•••––', '4': '••••–',
   '5': '•••••', '6': '–••••', '7': '––•••',
   '8': '–––••', '9': '––––•', '0': '–––––'
})

export const POPULAR_CATEGORIES = Object.freeze({
   ai: true,
   download: true,
   explore: true,
   games: true,
   maker: true,
   reaction: true,
   tools: true
})

export const FONT_VARIANTS = Object.freeze({
   0: '𝖺𝖻𝖼𝖽𝖾𝖿𝗀𝗁𝗂𝗃𝗄𝗅𝗆𝗇𝗈𝗉𝗊𝗋𝗌𝗍𝗎𝗏𝗐𝗑𝗒𝗓𝖠𝖡𝖢𝖣𝖤𝖥𝖦𝖧𝖨𝖩𝖪𝖫𝖬𝖭𝖮𝖯𝖰𝖱𝖲𝖳𝖴𝖵𝖶𝖷𝖸𝖹0123456789',
   1: '𝗮𝗯𝗰𝗱𝗲𝗳𝗴𝗵𝗶𝗷𝗸𝗹𝗺𝗻𝗼𝗽𝗾𝗿𝘀𝘁𝘂𝘃𝘄𝘅𝘆𝘇𝗔𝗕𝗖𝗗𝗘𝗙𝗚𝗛𝗜𝗝𝗞𝗟𝗠𝗡𝗢𝗣𝗤𝗥𝗦𝗧𝗨𝗩𝗪𝗫𝗬𝗭0123456789',
   2: '𝚊𝚋𝚌𝚍𝚎𝚏𝚐𝚑𝚒𝚓𝚔𝚕𝚖𝚗𝚘𝚙𝚚𝚛𝚜𝚝𝚞𝚟𝚠𝚡𝚢𝚣𝙰𝙱𝙲𝙳𝙴𝙵𝙶𝙷𝙸𝙹𝙺𝙻𝙼𝙽𝙾𝙿𝚀𝚁𝚂𝚃𝚄𝚅𝚆𝚇𝚈𝚉0123456789'
})

export const DE_MORSE = Object.fromEntries(Object.entries(MORSE).map(([k,v]) => [v, k]))

export const FONT_MAPS = Object.fromEntries(
   Object.entries(FONT_VARIANTS).map(([name, variant]) => {
      const variantChars = Array.from(variant)
      const sourceChars = Array.from(FONT_SOURCE)

      return [
         name,
         Object.fromEntries(
            sourceChars.map((c, i) => [c, variantChars[i]])
         )
      ]
   })
)

export const REACTION_TEXTS = Object.freeze({
   kiss: 'kisses',
   cry: 'cries over',
   wave: 'waves at',
   poke: 'pokes',
   waifu: 'admires a waifu with',
   neko: 'enjoys neko with',
   shinobu: 'looks at Shinobu with',
   megumin: 'explodes with Megumin and',
   bully: 'bullies',
   cuddle: 'cuddles',
   hug: 'hugs',
   awoo: 'howls awoo at',
   kicked: 'kicks',
   pat: 'pats the head of',
   smug: 'shows a smug face to',
   bonk: 'bonks',
   yeet: 'yeets',
   blush: 'blushes because of',
   smile: 'smiles at',
   highfive: 'high-fives',
   handhold: 'holds hands with',
   nom: 'noms',
   bite: 'bites',
   glomp: 'glomps',
   slap: 'slaps',
   kill: 'kills',
   happy: 'feels happy with',
   wink: 'winks at',
   dance: 'dances with',
   cringe: 'cringes at'
})

export const STATUS_REACTIONS = Object.freeze([
   '🤣', '🥹', '😭',
   '😋', '😎', '🤓',
   '🤪', '🥳', '😠',
   '😱', '🤔', '🫣'
])

export const WEBP_EXIF_HEADER = Buffer.from([
   0x49, 0x49, 0x2A,
   0x00, 0x08, 0x00,
   0x00, 0x00, 0x01,
   0x00, 0x41, 0x57,
   0x07, 0x00, 0x00,
   0x00, 0x00, 0x00,
   0x16, 0x00, 0x00,
   0x00
])

export const IMAGE_TO_WEBP = [
   '-an', '-sn',
   '-vf', 'scale=512:512:force_original_aspect_ratio=decrease:flags=neighbor,pad=512:512:-1:-1:color=0x00000000,format=rgba',
   '-c:v', 'libwebp',
   '-q:v', '50',
   '-lossless', '0',
   '-compression_level', '0',
   '-map_metadata', '-1',
   '-f', 'webp'
]

export const VIDEO_TO_WEBP = [
   '-ss', '00:00:00',
   '-t', '00:00:10',
   '-an', '-sn',
   '-vf', 'fps=15,scale=320:320:force_original_aspect_ratio=decrease:flags=neighbor,pad=320:320:-1:-1:color=0x00000000,format=rgba',
   '-c:v', 'libwebp',
   '-q:v', '60',
   '-lossless', '0',
   '-compression_level', '0',
   '-map_metadata', '-1',
   '-loop', '0',
   '-f', 'webp'
]

export const STICKER_TO_IMAGE = [
   '-frames:v', '1',
   '-vf', 'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,pad=512:512:-1:-1:color=0x00000000,format=rgba',
   '-an', '-sn',
   '-c:v', 'png',
   '-map_metadata', '-1',
   '-f', 'png'
]

export const STICKER_TO_VIDEO = [
   '-t', '00:00:10',
   '-an', '-sn',
   '-vf', 'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,pad=512:512:-1:-1:color=black,format=yuv420p',
   '-c:v', 'libx264',
   '-preset', 'veryfast',
   '-crf', '28',
   '-movflags', '+faststart',
   '-f', 'mp4'
]

export const AUDIO_TO_MPEG = [
   '-vn',
   '-c:a', 'libmp3lame',
   '-b:a', '96k',
   '-ac', '2',
   '-compression_level', '9',
   '-f', 'mp3'
]

export const AUDIO_TO_OPUS = [
   '-vn',
   '-c:a', 'libopus',
   '-b:a', '48k',
   '-ac', '1',
   '-vbr', 'off',
   '-compression_level', '0',
   '-application', 'voip',
   '-frame_duration', '20',
   '-map_metadata', '-1',
   '-f', 'ogg'
]

export const BRAT_GIF_ARGS = [
   '-an', '-sn',
   '-vf', 'fps=5,scale=320:320:force_original_aspect_ratio=decrease:flags=neighbor',
   '-c:v', 'libx264',
   '-preset', 'ultrafast',
   '-crf', '32',
   '-pix_fmt', 'yuv420p',
   '-movflags', '+faststart',
   '-f', 'mp4'
]

export const FFMPEG_CONCAT_ARGS = [
   '-f', 'concat',
   '-safe', '0'
]

export const SCHEMA = {
   get User() {
      return {
         _notifiedPremium: false,
         jid: null,
         lid: null,
         name: null,
         banned: false,
         historyChat: [],
         afkContext: {},
         afkTimestamp: -1,
         afkReason: '',
         limit: defaultLimit,
         limitResetDate: '',
         exp: 0,
         level: 1,
         lastExpAt: 0,
         energy: 100,
         premiumExpiry: 0,
         // Sesi CapCut per pengguna (lib/capcut-session.js): record
         // terenkripsi + metadata non-sensitif (metode, email tersamar,
         // cooldown buat akun). Kredensial hanya di dalam enkripsi.
         capcutSession: null,
         capcut: {},
         // Sesi DeepArena per pengguna (lib/deeparena-session.js):
         // record terenkripsi + metadata non-sensitif. Cookie hanya
         // di dalam enkripsi.
         deeparenaSession: null,
         deeparena: {},
         // Sesi Manus per pengguna (lib/manus-session.js): record
         // terenkripsi + metadata non-sensitif. Cookie hanya di enkripsi.
         manusSession: null,
         manus: {},
         // Sesi XPT per pengguna (lib/xpt-session.js): record
         // terenkripsi + metadata non-sensitif (metode, email tersamar,
         // model pilihan, topic per chat, cooldown buat akun).
         xptSession: null,
         xpt: {},
         // Alamat temp mail generator.email terakhir per pengguna
         // (.tempmail): hanya alamat+provider+daftar pesan terakhir,
         // bukan kredensial (inbox-nya publik per alamat).
         tempMail: null,
         // Sesi Duolingo per pengguna (lib/duolingo-session.js): record
         // terenkripsi + username non-sensitif. Cookie hanya di enkripsi.
         duolingoSession: null,
         duolingoUsername: null,
         // Pilihan kursus learn Duolingo per pengguna (null = kursus
         // aktif akun) + state learn aktif (kedaluwarsa 30 menit).
         duolingoCourse: null,
         duolingoLearn: null,
         // State auto learn Duolingo berjalan (batal via chat).
         duolingoAuto: null,
         agentMemory: [],
         agentReminders: [],
         // Backend agent owner (chatgpt/gateway/auto); pengguna biasa
         // selalu ChatGPT akunnya sendiri. Percakapan ChatGPT agent
         // per chat, terpisah dari percakapan .chatgpt/auto.
         agentBackend: 'auto',
         agentChatgptConversations: {},
         commandUsage: 0,
         callAttempt: 0,
         lastClaim: 0,
         lastSeen: 0,
         createdAt: 0,
         lastActiveAt: 0
      }
   },
   get Group() {
      return {
         _notifiedRent: false,
         id: null,
         name: null,
         left: false,
         welcome: false,
         mute: false,
         adminOnly: false,
         antiBot: false,
         antiDelete: false,
         antiPorn: false,
         antiSpam: false,
         antiWALink: false,
         antiLink: false,
         antiRejoin: false,
         antiTagAll: false,
         antiToxic: false,
         antiGroupStatus: false,
         antiTagStatus: false,
         autoSticker: false,
         memberLabelUpdate: false,
         sholatReminder: false,
         viewOnceForwarder: false,
         leftMessage: '',
         welcomeMessage: '',
         participants: {},
         rentExpiry: 0,
         lastActivity: 0
      }
   },
   get Setting() {
      return {
         partner: [],
         prefixes: ['.', '/', '!', '#', '🌱'],
         forbiddenWords: ['ajg', 'ajig', 'anjas', 'anjg', 'anjim', 'anjrot', 'anying', 'autis', 'bacod', 'bacot', 'bagong', 'bajingan', 'bangsad', 'bangsat', 'bastard', 'bego', 'bgsd', 'biadab', 'biadap', 'bitch', 'bngst', 'bodoh', 'bokep', 'cocote', 'coli', 'colmek', 'comli', 'dajjal', 'dancok', 'dongo', 'fuck', 'gelay', 'goblog', 'goblok', 'guoblog', 'guoblok', 'henceut', 'idiot', 'itil', 'jamet', 'jancok', 'jembut', 'jingan', 'kafir', 'kanjut', 'kanyut', 'keparat', 'kntl', 'kontol', 'loli', 'lont', 'lonte', 'meki', 'memek', 'ngentod', 'ngentot', 'ngewe', 'ngocok', 'ngtd', 'njeng', 'njing', 'njinx', 'oppai', 'pantek', 'pantek', 'peler', 'pepek', 'pilat', 'pler', 'pornhub', 'pucek', 'puki', 'pukimak', 'redhub', 'sange', 'setan', 'silit', 'telaso', 'tempek', 'tete', 'titit', 'tobrut', 'toket', 'tolol', 'tomlol', 'tytyd', 'xnxx'],
         disabledCommand: [],
         stickerCommand: {},
         self: false,
         afkNotifier: true,
         autoDownload: true,
         commandSuggestions: true,
         agentMode: false,
         agentSessions: {},
         // Owner boleh mengizinkan user belum-login-ChatGPT fallback ke
         // AI gateway; default mati (kunci gateway owner tidak dipakai
         // orang lain diam-diam).
         agentGatewayFallback: false,
         noPrefix: false,
         groupOnly: true,
         menuMusic: true,
         notifier: false,
         reactStatus: true,
         readMessage: true,
         rejectCall: true,
         secureLabel: false,
         slowMode: false,
         typingPresence: true,
         agentInstruction: '',
         aiGateway: {},
         configOverrides: {},
         amrenderPresets: {},
         premiumStore: { prices: {}, paymentInfo: '', pending: [] },
         registrations: [],
         menuMessage: '🌱 Halo +name\n\nSaya ROCCKY, sistem otomatis di WhatsApp yang membantu kamu mengunduh media dan mencari berbagai informasi langsung melalui WhatsApp.',
         newsletterId: '',
         broadcastCooldown: 10000,
         replyStyle: 3,
         menuStyle: 3,
         messageIngress: 0,
         messageEgress: 0,
         byteIngress: 0,
         byteEgress: 0,
         lastReset: 0
      }
   },
   // Task berdurasi panjang yang dicatat agar bisa dipulihkan setelah
   // restart (lib/job-recovery.js). Payload hanya data JSON aman.
   get Job() {
      return {
         id: null,
         type: '',
         payload: {},
         chatJid: '',
         sender: '',
         limitReserved: 0,
         limitResetDate: null,
         status: 'running',
         attempts: 0,
         createdAt: 0,
         updatedAt: 0,
         expiresAt: 0,
         progressMessageKey: null
      }
   },
   get Participant() {
      return {
         isAdmin: false,
         leftGroup: false,
         messages: 0,
         warningPoint: 0,
         warnings: {},
         lastSeen: 0
      }
   }
}
