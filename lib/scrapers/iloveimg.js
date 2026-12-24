/**
 * iLoveIMG Upscale (Tingkatkan Gambar) — standalone ESM, tanpa Chromium.
 *
 * Alur ini adalah hasil inspeksi Network DevTools halaman
 * https://www.iloveimg.com/id/tingkatkan-gambar:
 *
 *   1. GET  https://www.iloveimg.com/id/tingkatkan-gambar
 *      Halaman menyisipkan kredensial publik dan task per sesi:
 *        - ilovepdfConfig.token   (JWT publik, header Authorization: Bearer)
 *        - ilovepdfConfig.taskId  (token task acak, dipakai di semua request)
 *        - ilovepdfConfig.servers (mis. ["api1g","api2g", ...])
 *
 *   2. POST https://<server>.iloveimg.com/v1/upload
 *      multipart: task=<taskId>, file=<berkas>
 *      Respons: { "server_filename": "<hash>.jpg" }
 *
 *   3. POST https://<server>.iloveimg.com/v1/process
 *      multipart: task, tool=upscaleimage, packaged_filename,
 *                 multiplier=2|4, files[0][server_filename], files[0][filename]
 *      Respons: { "status": "TaskSuccess", "download_filename": "...", ... }
 *      Bila server membalas "TaskProcessing", status dipoll lewat
 *      GET /v1/task/<taskId> sampai TaskSuccess / TaskError.
 *
 *   4. GET  https://<server>.iloveimg.com/v1/download/<taskId>
 *      Header Authorization: Bearer <token>. Respons berupa berkas gambar
 *      (image/jpeg, image/png, ...) atau ZIP bila satu task berisi banyak file.
 *
 * Batas gratis tool ini (dari konfigurasi halaman): 6 MB per berkas,
 * 1 berkas per task, dan 33.177.600 piksel. Multiplier yang diterima hanya
 * 2 dan 4; nilai lain ditolak server ("Multiplier is invalid").
 *
 * Pemakaian:
 *
 *   import iloveimg, { iloveimgUpscale } from './iloveimg.js';
 *
 *   const hasil = await iloveimgUpscale('./foto.jpg', {
 *      multiplier: 4,
 *      outputPath: 'out/foto-hd.jpg',
 *   });
 *
 *   console.log(hasil.result.files[0].file.path);
 *
 *   // Input bisa path, URL gambar, Buffer, atau array semuanya:
 *   await iloveimgUpscale('https://contoh.test/foto.png', { multiplier: 2 });
 *   await iloveimgUpscale([Buffer.from(byteGambar)], { outputDir: 'out' });
 */
import { mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fetchBuffer, downloadLimit } from '../http.js';
import { assertAllowedFilePath } from '../file-guard.js';

const SITE_URL = 'https://www.iloveimg.com';
const TOOL_URL = `${SITE_URL}/id/tingkatkan-gambar`;
const TOOL = 'upscaleimage';
const API_VERSION = 'v1';
const DEFAULT_SERVERS = ['api1g', 'api2g', 'api3g'];
const USER_AGENT =
   'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
   'Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 1_500;
const DEFAULT_POLL_TIMEOUT_MS = 180_000;
const HTML_LIMIT = 2 * 1024 * 1024;
const JSON_LIMIT = 1024 * 1024;
const POLLABLE_STATUSES = new Set(['TaskProcessing', 'TaskQueue', 'TaskStarting', 'TaskWaiting']);

const FREE_LIMITS = Object.freeze({
   mb: 6,
   files: 1,
   pxsize: 33_177_600,
});

const MULTIPLIERS = new Set([2, 4]);

const MIME_BY_EXT = Object.freeze({
   jpg: 'image/jpeg',
   jpeg: 'image/jpeg',
   png: 'image/png',
   gif: 'image/gif',
   webp: 'image/webp',
   tif: 'image/tiff',
   tiff: 'image/tiff',
   bmp: 'image/bmp',
   avif: 'image/avif',
});

export class IloveImgError extends Error {
   /**
    * @param {string} message
    * @param {{ code?: string, status?: number|null, details?: unknown, cause?: unknown }} [options]
    */
   constructor(message, options = {}) {
      super(message, options.cause ? { cause: options.cause } : undefined);
      this.name = 'IloveImgError';
      this.code = options.code ?? 'ILOVEIMG_FAILED';
      this.status = options.status ?? null;
      this.details = options.details ?? null;
   }

   toJSON() {
      return { name: this.name, code: this.code, status: this.status, message: this.message };
   }
}

function badInput(message, details = null) {
   return new IloveImgError(message, { code: 'ILOVEIMG_BAD_INPUT', status: 400, details });
}

function positiveInteger(value, fallback, name, maximum = Number.MAX_SAFE_INTEGER) {
   if (value == null || value === '') return fallback;
   const number = Number(value);
   if (!Number.isInteger(number) || number <= 0) throw new TypeError(`${name} harus bilangan bulat positif`);
   return Math.min(number, maximum);
}

/**
 * Normalisasi pengali resolusi. Server hanya menerima 2 dan 4.
 *
 * @param {unknown} value
 * @returns {2|4}
 */
export function normalizeMultiplier(value = 4) {
   const normalized = String(value ?? '')
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, '');
   const aliases = {
      '2': 2,
      '2x': 2,
      x2: 2,
      sedang: 2,
      medium: 2,
      '4': 4,
      '4x': 4,
      x4: 4,
      hd: 4,
      tinggi: 4,
      high: 4,
      ultra: 4,
   };
   const multiplier = aliases[normalized];
   if (!multiplier) {
      throw badInput(`Multiplier tidak didukung: ${value} (gunakan 2 atau 4)`, {
         supported: [2, 4],
      });
   }
   return multiplier;
}

/**
 * Baca token, taskId, server, dan batas berkas dari HTML halaman tool.
 *
 * @param {string} html
 * @returns {{ token: string, taskId: string, servers: string[], limits: { mb: number, files: number, pxsize: number|null } }}
 */
export function parsePageConfig(html) {
   const text = String(html ?? '');
   const token = text.match(/"token"\s*:\s*"([A-Za-z0-9._-]+)"/)?.[1] ?? null;
   const taskId =
      text.match(/ilovepdfConfig\.taskId\s*=\s*'([A-Za-z0-9_-]+)'/)?.[1] ??
      text.match(/"taskId"\s*:\s*"([A-Za-z0-9_-]+)"/)?.[1] ??
      null;

   let servers = [];
   const serversRaw = text.match(/"servers"\s*:\s*(\[[^\]]*\])/)?.[1];
   if (serversRaw) {
      try {
         const parsed = JSON.parse(serversRaw);
         if (Array.isArray(parsed)) servers = parsed.filter((item) => typeof item === 'string' && item.length > 0);
      } catch {
         servers = [];
      }
   }

   const limitsRaw = text.match(/"upscaleimage"\s*:\s*\{([^}]*)\}/)?.[1] ?? '';
   const mb = Number(limitsRaw.match(/"mb"\s*:\s*(\d+)/)?.[1]);
   const files = Number(limitsRaw.match(/"files"\s*:\s*(\d+)/)?.[1]);
   const pxsize = Number(limitsRaw.match(/"pxsize"\s*:\s*(\d+)/)?.[1]);
   const limits = {
      mb: Number.isFinite(mb) && mb > 0 ? mb : FREE_LIMITS.mb,
      files: Number.isFinite(files) && files > 0 ? files : FREE_LIMITS.files,
      pxsize: Number.isFinite(pxsize) && pxsize > 0 ? pxsize : FREE_LIMITS.pxsize,
   };

   if (!token || !taskId) {
      throw new IloveImgError('Halaman iLoveIMG tidak memuat token/taskId yang dipakai tool', {
         code: 'ILOVEIMG_PAGE_FAILED',
         status: 502,
         details: { has_token: Boolean(token), has_task_id: Boolean(taskId) },
      });
   }

   return { token, taskId, servers: servers.length > 0 ? servers : [...DEFAULT_SERVERS], limits };
}

/**
 * Deteksi tipe, lebar, dan tinggi gambar dari magic bytes.
 * Dipakai untuk validasi batas piksel dan penamaan berkas.
 *
 * @param {Uint8Array} bytes
 * @returns {{ type: string|null, mime: string|null, width: number|null, height: number|null }}
 */
export function detectImage(bytes) {
   const buffer = Buffer.from(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength ?? bytes.length);
   const empty = { type: null, mime: null, width: null, height: null };
   if (buffer.length < 12) return empty;

   if (buffer[0] === 0xff && buffer[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < buffer.length) {
         if (buffer[offset] !== 0xff) {
            offset += 1;
            continue;
         }
         const marker = buffer[offset + 1];
         const length = buffer.readUInt16BE(offset + 2);
         if ((marker >= 0xc0 && marker <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(marker)) {
            return {
               type: 'jpg',
               mime: 'image/jpeg',
               height: buffer.readUInt16BE(offset + 5),
               width: buffer.readUInt16BE(offset + 7),
            };
         }
         if (length < 2) break;
         offset += 2 + length;
      }
      return { type: 'jpg', mime: 'image/jpeg', width: null, height: null };
   }

   if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      return {
         type: 'png',
         mime: 'image/png',
         width: buffer.readUInt32BE(16),
         height: buffer.readUInt32BE(20),
      };
   }

   const head = buffer.subarray(0, 6).toString('ascii');
   if (head === 'GIF87a' || head === 'GIF89a') {
      return {
         type: 'gif',
         mime: 'image/gif',
         width: buffer.readUInt16LE(6),
         height: buffer.readUInt16LE(8),
      };
   }

   if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
      const chunk = buffer.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8 ' && buffer.length >= 30) {
         return {
            type: 'webp',
            mime: 'image/webp',
            width: buffer.readUInt16LE(26) & 0x3fff,
            height: buffer.readUInt16LE(28) & 0x3fff,
         };
      }
      if (chunk === 'VP8L' && buffer.length >= 25) {
         const bits = buffer.readUInt32LE(21);
         return {
            type: 'webp',
            mime: 'image/webp',
            width: (bits & 0x3fff) + 1,
            height: ((bits >> 14) & 0x3fff) + 1,
         };
      }
      if (chunk === 'VP8X' && buffer.length >= 30) {
         return {
            type: 'webp',
            mime: 'image/webp',
            width: buffer.readUIntLE(24, 3) + 1,
            height: buffer.readUIntLE(27, 3) + 1,
         };
      }
      return { type: 'webp', mime: 'image/webp', width: null, height: null };
   }

   if (buffer.subarray(0, 4).toString('ascii') === 'II*\u0000' || buffer.subarray(0, 4).toString('ascii') === 'MM\u0000*') {
      return { type: 'tiff', mime: 'image/tiff', width: null, height: null };
   }

   if (buffer[0] === 0x42 && buffer[1] === 0x4d) {
      return {
         type: 'bmp',
         mime: 'image/bmp',
         width: buffer.readInt32LE(18),
         height: Math.abs(buffer.readInt32LE(22)),
      };
   }

   return empty;
}

function safeTitle(name) {
   return (
      String(name || 'gambar')
         .normalize('NFKC')
         .replace(/\.[A-Za-z0-9]{1,5}$/, '')
         .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
         .replace(/\s+/g, ' ')
         .replace(/[. ]+$/g, '')
         .trim()
         .slice(0, 120)
         .trim() || 'gambar'
   );
}

function extensionOf(name) {
   return String(name ?? '')
      .toLowerCase()
      .match(/\.([a-z0-9]{1,5})$/)?.[1] ?? null;
}

function fileNameFor(fromName, ext) {
   return `${safeTitle(fromName)}.${ext || 'jpg'}`;
}

function baseUrl(server) {
   const name = String(server ?? '').trim().toLowerCase();
   const host = name.includes('.') ? name : `${name}.iloveimg.com`;
   if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || !(host === 'iloveimg.com' || host.endsWith('.iloveimg.com'))) {
      throw new IloveImgError(`Server iLoveIMG tidak valid: ${server}`, { code: 'ILOVEIMG_PAGE_FAILED', status: 502 });
   }
   return `https://${host}/${API_VERSION}`;
}

function timeoutError(timeoutMs, label) {
   return new IloveImgError(`Timeout ${timeoutMs}ms saat ${label}`, {
      code: 'ILOVEIMG_TIMEOUT',
      status: 408,
   });
}

function tooLarge(maxBytes, label) {
   return new IloveImgError(`${label} melebihi batas ${maxBytes} byte`, {
      code: 'ILOVEIMG_TOO_LARGE',
      status: 413,
      details: { max_bytes: maxBytes },
   });
}

function isTimeout(error) {
   return error?.name === 'TimeoutError' || error?.name === 'AbortError';
}

function apiError(payload, status, fallback) {
   const message =
      payload?.error?.message ||
      payload?.message ||
      (typeof payload?.error === 'string' ? payload.error : null) ||
      fallback;
   const params = payload?.error?.param ?? null;
   const reported = Number(payload?.error?.code);
   return new IloveImgError(message, {
      code: 'ILOVEIMG_API_ERROR',
      status: status && status >= 400 ? status : Number.isFinite(reported) && reported >= 400 ? reported : status ?? null,
      details: params ?? payload ?? null,
   });
}

function parseJson(buffer, error) {
   const text = buffer.toString('utf8');
   if (!text) return null;
   try {
      return JSON.parse(text);
   } catch {
      throw error ?? new IloveImgError('Respons API bukan JSON', { code: 'ILOVEIMG_BAD_JSON' });
   }
}

async function requestJson(url, options) {
   const { fetchImpl, method = 'POST', headers = {}, body, timeoutMs, signal, label } = options;
   let result;
   try {
      // Bounded transport; API calls carry the session token, so a redirect
      // must stay on the same API host.
      result = await fetchBuffer(url, {
         method, headers, body, timeoutMs, signal, fetchImpl, readErrorBody: true, maxBytes: JSON_LIMIT,
         validateRedirect: (target) => {
            if (target.hostname !== new URL(url).hostname) throw new IloveImgError('iLoveIMG mengalihkan API ke host yang tidak diizinkan', { code: 'ILOVEIMG_NETWORK' });
         },
      });
   } catch (error) {
      if (error instanceof IloveImgError) throw error;
      if (isTimeout(error)) throw timeoutError(timeoutMs, label);
      if (error?.code === 'DOWNLOAD_LIMIT') throw tooLarge(JSON_LIMIT, 'Respons API iLoveIMG');
      throw new IloveImgError(`Gagal menghubungi iLoveIMG: ${error?.message ?? error}`, {
         code: 'ILOVEIMG_NETWORK',
         cause: error,
      });
   }

   const payload = parseJson(result.buffer);
   if (result.status < 200 || result.status >= 300) throw apiError(payload, result.status, `iLoveIMG membalas HTTP ${result.status}`);
   return { payload, status: result.status };
}

/**
 * Ambil konfigurasi sesi dari halaman tool. `token` dan `taskId` boleh
 * diberikan pemanggil untuk memakai ulang sesi yang sudah ada.
 *
 * @param {object} options
 * @returns {Promise<{ token: string, taskId: string, servers: string[], limits: object }>}
 */
async function loadSession(options) {
   const { fetchImpl, timeoutMs, signal, gotToken, gotTaskId } = options;
   if (gotToken && gotTaskId) {
      return { token: gotToken, taskId: gotTaskId, servers: options.servers ?? [...DEFAULT_SERVERS], limits: FREE_LIMITS };
   }

   let result;
   try {
      result = await fetchBuffer(TOOL_URL, {
         headers: {
            'user-agent': USER_AGENT,
            accept: 'text/html,application/xhtml+xml',
            'accept-language': 'id-ID,id;q=0.9,en;q=0.8',
         },
         timeoutMs, signal, fetchImpl, readErrorBody: true, maxBytes: HTML_LIMIT,
      });
   } catch (error) {
      if (isTimeout(error)) throw timeoutError(timeoutMs, 'memuat halaman iLoveIMG');
      if (error?.code === 'DOWNLOAD_LIMIT') throw tooLarge(HTML_LIMIT, 'Halaman iLoveIMG');
      throw new IloveImgError(`Gagal memuat halaman iLoveIMG: ${error?.message ?? error}`, {
         code: 'ILOVEIMG_NETWORK',
         cause: error,
      });
   }

   if (result.status < 200 || result.status >= 300) {
      throw new IloveImgError(`Halaman iLoveIMG membalas HTTP ${result.status}`, {
         code: 'ILOVEIMG_PAGE_FAILED',
         status: result.status,
      });
   }

   const config = parsePageConfig(result.buffer.toString('utf8'));
   return {
      token: gotToken ?? config.token,
      taskId: gotTaskId ?? config.taskId,
      servers: options.servers ?? config.servers,
      limits: config.limits,
   };
}

function checkInputBytes(bytes, options, source) {
   if (bytes.length > options.maxInputBytes) {
      throw new IloveImgError(`Gambar ${source} melebihi batas ${options.maxInputBytes} byte`, {
         code: 'ILOVEIMG_TOO_LARGE',
         status: 413,
         details: { max_bytes: options.maxInputBytes },
      });
   }
   return bytes;
}

async function loadInput(input, options) {
   if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
      const bytes = checkInputBytes(Buffer.from(input), options, 'input');
      const detected = detectImage(bytes);
      return { bytes, name: options.filename ?? null, source: 'buffer', source_url: null, detected };
   }

   const text = String(input ?? '').trim();
   if (!text) throw badInput('Input gambar tidak boleh kosong');

   if (/^https?:\/\//i.test(text)) {
      // Cap ditegakkan transport saat streaming (content-length + byte
      // aktual), bukan setelah seluruh gambar ter-buffer di memori.
      let result;
      try {
         result = await fetchBuffer(text, {
            headers: { 'user-agent': USER_AGENT, accept: 'image/*,*/*;q=0.5' },
            timeoutMs: options.timeoutMs, signal: options.signal, fetchImpl: options.fetchImpl,
            readErrorBody: true, maxBytes: options.maxInputBytes,
         });
      } catch (error) {
         if (isTimeout(error)) throw timeoutError(options.timeoutMs, 'mengunduh gambar sumber');
         if (error?.code === 'DOWNLOAD_LIMIT') throw tooLarge(options.maxInputBytes, 'Gambar sumber');
         throw new IloveImgError(`Gagal mengunduh gambar sumber: ${error?.message ?? error}`, {
            code: 'ILOVEIMG_INPUT_FETCH_FAILED',
            cause: error,
         });
      }
      if (result.status < 200 || result.status >= 300) {
         throw new IloveImgError(`Gambar sumber membalas HTTP ${result.status}`, {
            code: 'ILOVEIMG_INPUT_FETCH_FAILED',
            status: result.status,
         });
      }
      const bytes = result.buffer;
      const url = new URL(text);
      const fromUrl = decodeURIComponent(url.pathname.split('/').pop() || 'gambar');
      const detected = detectImage(bytes);
      return {
         bytes,
         name: options.filename ?? (extensionOf(fromUrl) ? fromUrl : null),
         source: 'url',
         source_url: text,
         detected,
      };
   }

   let bytes;
   try {
      // Local inputs are confined to media/temp; never upload arbitrary files.
      text = await assertAllowedFilePath(text);
      const info = await stat(text);
      if (info.size > options.maxInputBytes) throw tooLarge(options.maxInputBytes, 'Gambar lokal');
      bytes = await readFile(text);
   } catch (error) {
      if (error instanceof IloveImgError) throw error;
      throw new IloveImgError(`Berkas lokal tidak bisa dibaca: ${text}`, {
         code: 'ILOVEIMG_BAD_INPUT',
         status: 400,
         cause: error,
      });
   }
   checkInputBytes(bytes, options, 'lokal');
   const detected = detectImage(bytes);
   return {
      bytes,
      name: options.filename ?? path.basename(text),
      source: 'file',
      source_url: null,
      path: text,
      detected,
   };
}

async function uploadFile(session, apiBase, file, options) {
   const form = new FormData();
   form.append('task', session.taskId);
   form.append('file', new Blob([file.bytes], { type: file.mime }), file.name);
   form.append('v', '1');

   const { payload } = await requestJson(`${apiBase}/upload`, {
      ...options,
      body: form,
      headers: {
         authorization: `Bearer ${session.token}`,
         accept: 'application/json',
         origin: SITE_URL,
         referer: `${SITE_URL}/`,
      },
      label: 'upload gambar',
   });

   const serverFilename = payload?.server_filename;
   if (typeof serverFilename !== 'string' || !serverFilename) {
      throw new IloveImgError('Upload tidak mengembalikan server_filename', {
         code: 'ILOVEIMG_UPLOAD_FAILED',
         details: payload,
      });
   }
   return serverFilename;
}

async function processTask(session, apiBase, files, multiplier, options) {
   const form = new FormData();
   form.append('task', session.taskId);
   form.append('tool', TOOL);
   form.append('packaged_filename', 'iloveimg-upscaled');
   form.append('multiplier', String(multiplier));
   files.forEach((file, index) => {
      form.append(`files[${index}][server_filename]`, file.server_filename);
      form.append(`files[${index}][filename]`, file.filename);
   });

   const { payload } = await requestJson(`${apiBase}/process`, {
      ...options,
      body: form,
      headers: {
         authorization: `Bearer ${session.token}`,
         accept: 'application/json',
         origin: SITE_URL,
         referer: `${SITE_URL}/`,
      },
      label: 'memproses tingkatkan gambar',
   });

   if (payload?.status === 'TaskSuccess') return payload;
   if (payload?.status && POLLABLE_STATUSES.has(payload.status)) return pollTask(session, apiBase, options);
   throw apiError(payload, 200, 'iLoveIMG tidak menyelesaikan tugas tingkatkan gambar');
}

async function pollTask(session, apiBase, options) {
   const deadline = Date.now() + options.pollTimeoutMs;
   let lastStatus = null;

   while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, options.pollIntervalMs));
      const { payload } = await requestJson(`${apiBase}/task/${session.taskId}`, {
         ...options,
         method: 'GET',
         body: undefined,
         headers: {
            authorization: `Bearer ${session.token}`,
            accept: 'application/json',
            referer: `${SITE_URL}/`,
         },
         label: 'memeriksa status tugas',
      });
      lastStatus = payload?.status ?? lastStatus;
      if (payload?.status === 'TaskSuccess') return payload;
      if (payload?.status === 'TaskError' || payload?.status === 'TaskFailed') {
         throw new IloveImgError(payload?.status_message || 'Tugas iLoveIMG gagal diproses', {
            code: 'ILOVEIMG_PROCESS_FAILED',
            status: 502,
            details: payload,
         });
      }
   }

   throw new IloveImgError('Tugas iLoveIMG melewati batas waktu polling', {
      code: 'ILOVEIMG_TIMEOUT',
      status: 504,
      details: { last_status: lastStatus },
   });
}

async function saveDownload(session, apiBase, targetPath, options) {
   const downloadUrl = `${apiBase}/download/${session.taskId}`;
   let result;
   try {
      // Cap hasil (default downloadLimit global) ditegakkan saat streaming;
      // token sesi membuat redirect harus tetap di host API yang sama.
      result = await fetchBuffer(downloadUrl, {
         headers: {
            authorization: `Bearer ${session.token}`,
            accept: '*/*',
            referer: `${SITE_URL}/`,
         },
         timeoutMs: options.downloadTimeoutMs, signal: options.signal, fetchImpl: options.fetchImpl,
         readErrorBody: true, maxBytes: options.maxDownloadBytes,
         validateRedirect: (target) => {
            if (target.hostname !== new URL(downloadUrl).hostname) throw new IloveImgError('iLoveIMG mengalihkan unduhan ke host yang tidak diizinkan', { code: 'ILOVEIMG_NETWORK' });
         },
      });
   } catch (error) {
      if (error instanceof IloveImgError) throw error;
      if (isTimeout(error)) throw timeoutError(options.downloadTimeoutMs, 'mengunduh hasil');
      if (error?.code === 'DOWNLOAD_LIMIT') throw tooLarge(options.maxDownloadBytes, 'Unduhan hasil');
      throw new IloveImgError(`Gagal mengunduh hasil: ${error?.message ?? error}`, {
         code: 'ILOVEIMG_NETWORK',
         cause: error,
      });
   }

   const contentType = (result.contentType || '').toLowerCase();
   if (result.status < 200 || result.status >= 300 || contentType.includes('application/json') || contentType.includes('text/html')) {
      let payload = null;
      try {
         payload = parseJson(result.buffer);
      } catch {
         payload = null;
      }
      throw apiError(payload, result.status, `Unduhan hasil membalas HTTP ${result.status}`);
   }

   const bytes = result.buffer;
   if (bytes.length === 0) {
      throw new IloveImgError('Unduhan hasil kosong', { code: 'ILOVEIMG_DOWNLOAD_FAILED' });
   }

   let saved = null;
   if (targetPath) {
      const absolute = path.resolve(targetPath);
      await mkdir(path.dirname(absolute), { recursive: true });
      let file;
      try {
         file = await open(absolute, options.overwrite ? 'w' : 'wx');
      } catch (error) {
         if (error.code === 'EEXIST') {
            throw new IloveImgError(`Berkas ${targetPath} sudah ada`, {
               code: 'ILOVEIMG_FILE_EXISTS',
               status: 409,
               cause: error,
            });
         }
         throw error;
      }
      try {
         await file.writeFile(bytes);
      } catch (error) {
         await rm(absolute, { force: true }).catch(() => {});
         throw error;
      } finally {
         await file.close().catch(() => {});
      }
      saved = {
         path: targetPath,
         bytes: bytes.length,
         content_type: contentType || null,
      };
   }

   return { bytes, content_type: contentType || null, file: saved };
}

function checkLimits(limits, file, multiplier) {
   const maxBytes = limits.mb * 1024 * 1024;
   if (file.bytes.length > maxBytes) {
      throw new IloveImgError(
         `Ukuran gambar ${file.bytes.length} byte melebihi batas ${limits.mb} MB untuk tool gratis`,
         {
            code: 'ILOVEIMG_LIMIT',
            status: 413,
            details: { max_bytes: maxBytes },
         },
      );
   }
   const { width, height } = file;
   if (limits.pxsize && width && height && width * height > limits.pxsize) {
      throw new IloveImgError(
         `Gambar ${width}x${height} melebihi batas ${limits.pxsize} piksel untuk tool gratis`,
         {
            code: 'ILOVEIMG_LIMIT',
            status: 413,
            details: { max_pixels: limits.pxsize, width, height },
         },
      );
   }
   if (width && height && width * multiplier * height * multiplier > limits.pxsize * 2) {
      throw badInput(
         `Hasil ${width * multiplier}x${height * multiplier} terlalu besar; turunkan multiplier`,
         { width, height, multiplier },
      );
   }
}

async function runOne(input, options, session) {
   const loaded = await loadInput(input, options);
   const detected = loaded.detected;
   if (!detected.type) {
      throw badInput('Berkas input bukan gambar yang didukung (jpg, png, gif, webp, tiff, bmp)');
   }
   const ext = extensionOf(loaded.name) ?? detected.type;
   const filename = fileNameFor(loaded.name ?? `gambar-${Date.now()}`, ext);
   const mime = MIME_BY_EXT[ext] ?? detected.mime ?? 'application/octet-stream';

   const file = {
      bytes: loaded.bytes,
      name: filename,
      mime,
      type: detected.type,
      width: detected.width,
      height: detected.height,
   };
   checkLimits(session.limits, file, options.multiplier);

   const targetPath =
      options.outputPath && options.inputs.length === 1
         ? options.outputPath
         : options.outputDir
           ? path.join(options.outputDir, `${safeTitle(filename)}-${options.multiplier}x.${detected.type}`)
           : null;

   let lastError;
   for (const server of session.servers.slice(0, options.maxServers)) {
      const apiBase = baseUrl(server);
      try {
         const serverFilename = await uploadFile(session, apiBase, file, options);
         const result = await processTask(
            session,
            apiBase,
            [{ server_filename: serverFilename, filename }],
            options.multiplier,
            options,
         );
         const download = await saveDownload(session, apiBase, targetPath, options);

         return {
            input: {
               name: loaded.name,
               source: loaded.source,
               source_url: loaded.source_url,
               bytes: loaded.bytes.length,
               type: detected.type,
               mime,
               width: detected.width,
               height: detected.height,
            },
            filename,
            server,
            server_filename: serverFilename,
            multiplier: options.multiplier,
            output: {
               filename: result.download_filename || `${safeTitle(filename)}@${options.multiplier}x.${detected.type}`,
               bytes: download.bytes.length,
               content_type: download.content_type,
               width: detected.width ? detected.width * options.multiplier : null,
               height: detected.height ? detected.height * options.multiplier : null,
            },
            timer: result.timer ?? null,
            task_id: session.taskId,
            download_url: `${apiBase}/download/${session.taskId}`,
            file: download.file,
            data: download.file ? undefined : download.bytes,
         };
      } catch (error) {
         lastError = error;
         if (!['ILOVEIMG_NETWORK', 'ILOVEIMG_TIMEOUT'].includes(error?.code)) break;
      }
   }
   throw lastError;
}

/**
 * Tingkatkan resolusi satu atau banyak gambar lewat iLoveIMG.
 *
 * @param {string|Buffer|Uint8Array|Array<string|Buffer|Uint8Array>} input
 *   Path lokal, URL gambar, Buffer, atau array campuran.
 * @param {object} [options]
 * @param {number|string} [options.multiplier] 2 atau 4 (alias "2x"/"4x"/"hd")
 * @param {string} [options.outputPath] path hasil untuk satu input
 * @param {string} [options.outputDir] folder hasil untuk banyak input
 * @param {string} [options.filename] nama berkas yang dikirim ke iLoveIMG
 * @param {boolean} [options.overwrite] timpa berkas hasil yang sudah ada
 * @param {boolean} [options.checkLimits] validasi batas gratis (default true)
 * @param {number} [options.timeoutMs] timeout request API/halaman
 * @param {number} [options.pollIntervalMs] jeda polling status task
 * @param {number} [options.pollTimeoutMs] batas waktu polling
 * @param {number} [options.downloadTimeoutMs] timeout unduhan hasil
 * @param {number} [options.maxInputBytes] batas ukuran gambar sumber
 * @param {number} [options.maxDownloadBytes] batas ukuran hasil unduhan
 * @param {string} [options.token] JWT publik; bila diisi bersama taskId, halaman tidak dimuat
 * @param {string} [options.taskId] task iLoveIMG yang sudah ada
 * @param {string[]} [options.servers] daftar server API (mis. ["api1g"])
 * @param {AbortSignal} [options.signal]
 * @param {typeof fetch} [options.fetchImpl]
 */
export async function iloveimgUpscale(input, options = {}) {
   const {
      multiplier = 4,
      outputPath,
      outputDir,
      timeoutMs = DEFAULT_TIMEOUT_MS,
      pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
      pollTimeoutMs = DEFAULT_POLL_TIMEOUT_MS,
      downloadTimeoutMs = DEFAULT_TIMEOUT_MS,
      maxInputBytes,
      maxDownloadBytes,
      token,
      taskId,
      servers,
      signal,
      fetchImpl = globalThis.fetch,
   } = options;

   if (typeof fetchImpl !== 'function') throw new TypeError('fetch tidak tersedia di runtime ini');
   if (outputPath && outputDir) throw badInput('Pilih outputPath atau outputDir, bukan keduanya');
   const inputs = Array.isArray(input) ? input : [input];
   if (inputs.length === 0) throw badInput('Minimal satu gambar harus diberikan');
   if (inputs.length > 1 && outputPath) throw badInput('outputPath hanya untuk satu input; pakai outputDir');

   const explicitSession = Boolean(token && taskId);
   if (explicitSession && inputs.length > 1 && !options.allowSharedTask) {
      throw badInput('token/taskId hanya untuk satu gambar; kosongkan agar tiap gambar memakai task sendiri');
   }

   const loadFreshSession = async () => {
      const session = await loadSession({
         fetchImpl,
         timeoutMs,
         signal,
         gotToken: token,
         gotTaskId: taskId,
         servers,
      });
      if (options.checkLimits === false) session.limits = { mb: Number.MAX_SAFE_INTEGER, files: 99, pxsize: null };
      return session;
   };

   const shared = {
      ...options,
      multiplier: normalizeMultiplier(multiplier),
      fetchImpl,
      timeoutMs,
      pollIntervalMs: positiveInteger(pollIntervalMs, DEFAULT_POLL_INTERVAL_MS, 'pollIntervalMs'),
      pollTimeoutMs: positiveInteger(pollTimeoutMs, DEFAULT_POLL_TIMEOUT_MS, 'pollTimeoutMs'),
      downloadTimeoutMs: positiveInteger(downloadTimeoutMs, DEFAULT_TIMEOUT_MS, 'downloadTimeoutMs'),
      maxInputBytes: positiveInteger(maxInputBytes, downloadLimit(), 'maxInputBytes'),
      maxDownloadBytes: positiveInteger(maxDownloadBytes, downloadLimit(), 'maxDownloadBytes'),
      maxServers: 3,
      signal,
      inputs,
   };

   const files = [];
   const session = await loadFreshSession();
   for (const [index, item] of inputs.entries()) {
      const fileSession = index === 0 || explicitSession ? session : await loadFreshSession();
      files.push(await runOne(item, shared, fileSession));
   }

   const totalOutputBytes = files.reduce((sum, item) => sum + item.output.bytes, 0);
   const result = {
      task_id: session.taskId,
      task_ids: files.map((file) => file.task_id),
      tool: TOOL,
      multiplier: shared.multiplier,
      servers: session.servers.slice(0, 3),
      total_files: files.length,
      total_output_bytes: totalOutputBytes,
      files,
   };
   if (files.length === 1) {
      result.file = files[0].file;
      result.output = files[0].output;
      result.download_url = files[0].download_url;
   }

   return {
      status: 200,
      success: true,
      message: 'Gambar berhasil ditingkatkan',
      source: 'iloveimg',
      result,
   };
}

export { iloveimgUpscale as iloveimg };
export { iloveimgUpscale as upscaleImage };
export default iloveimgUpscale;
