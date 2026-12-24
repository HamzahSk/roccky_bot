import { realpath } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

// Local file inputs to helpers are confined to the bot's own media/temp
// trees. A path string
// from a user/provider must never read arbitrary files (config, session,
// database) and hand them to an uploader or chat.
export const allowedFileRoots = () => {
   const roots = [
      resolve(process.cwd(), 'media'),
      resolve(process.cwd(), global.temporaryFolder || 'temp'),
      ...(Array.isArray(global.allowedFileRoots) ? global.allowedFileRoots.map(root => resolve(String(root))) : [])
   ]
   return [...new Set(roots)]
}

const isInside = (path, root) => path === root || path.startsWith(root + sep)

export const assertAllowedFilePath = async (input, { roots = allowedFileRoots() } = {}) => {
   if (typeof input !== 'string' || !input)
      throw Object.assign(new TypeError('Invalid file path'), { code: 'FILE_PATH_NOT_ALLOWED' })
   // realpath resolves symlinks, so a link inside temp cannot escape it.
   const real = await realpath(resolve(input)).catch(error => {
      throw Object.assign(new Error('File not found or not readable'), { code: 'FILE_PATH_NOT_ALLOWED', cause: error })
   })
   const realRoots = []
   for (const root of roots) realRoots.push(await realpath(root).catch(() => resolve(root)))
   if (!realRoots.some(root => isInside(real, root)))
      throw Object.assign(new Error('File path is outside the allowed media/temp directories'), { code: 'FILE_PATH_NOT_ALLOWED' })
   return real
}
