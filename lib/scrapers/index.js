import { loadDirectory } from '../directory-loader.js'
export const Scrap = {}
let loaded
export default function loadScrap() {
   return loaded ||= loadDirectory(import.meta.url, module => Object.assign(Scrap, module)).then(() => Scrap)
}
