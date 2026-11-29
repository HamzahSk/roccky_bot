import { loadDirectory } from '../directory-loader.js'
export const Func = {}
let loaded
export default function loadFunc() {
   return loaded ||= loadDirectory(import.meta.url, module => Object.assign(Func, module)).then(() => Func)
}
