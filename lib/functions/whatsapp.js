import { Func } from '#func'

export const isJidGroup = (jid) =>
   typeof jid === 'string' &&
   jid.endsWith('@g.us')

export const isJidBroadcast = (jid) =>
   typeof jid === 'string' &&
   jid.endsWith('@broadcast')

export const isJidNewsletter = (jid) =>
   typeof jid === 'string' &&
   jid.endsWith('@newsletter')

export const isJidUser = (jid) =>
   typeof jid === 'string' &&
   jid.endsWith('@s.whatsapp.net')

export const isJidBot = (jid) =>
   typeof jid === 'string' &&
   jid.endsWith('@bot')

export const isJidStatus = (jid) =>
   jid === 'status@broadcast'

export const decodeJid = (jid) => {
   if (!jid || typeof jid !== 'string')
      return jid

   // 628xxx:12@s.whatsapp.net
   if (jid.includes(':')) {
      const [user] = jid.split(':')
      const server = jid.split('@')[1]

      return `${user}@${server}`
   }

   return jid
}

export const areJidsSameUser = (jid1, jid2) => {
   if (!jid1 || !jid2)
      return false

   return Func.decodeJid(jid1) === Func.decodeJid(jid2)
}

export const WA_DEFAULT_EPHEMERAL = 7 * 24 * 60 * 60

// Delay / sleep
export const delay = (ms = 0) =>
   new Promise(resolve => setTimeout(resolve, Number(ms)))

// Normalize jid
export const jidNormalizedUser = (jid = '') => {
   return jid
      ?.replace(/:\d+@/gi, '@')
      ?.trim()
}

// PN User
export const isPnUser = (jid = '') => {
   jid = Func.jidNormalizedUser(jid)

   return (
      jid.endsWith('@s.whatsapp.net') &&
      /^\d+@s\.whatsapp\.net$/i.test(jid)
   )
}

// Hosted PN User
export const isHostedPnUser = (jid = '') => {
   jid = Func.jidNormalizedUser(jid)

   return (
      jid.includes('@hosted') &&
      jid.includes('.s.whatsapp.net')
   )
}

// LID User
export const isLidUser = (jid = '') => {
   jid = Func.jidNormalizedUser(jid)

   return jid.endsWith('@lid')
}

// Hosted LID User
export const isHostedLidUser = (jid = '') => {
   jid = Func.jidNormalizedUser(jid)

   return (
      jid.includes('@hosted') &&
      jid.endsWith('@lid')
   )
}
