// Pintarnya job listings (api.pintarnya.com), adapted from the standalone
// scraper by ayashiiiyo:
// https://gist.github.com/ayashiiiyo/da34a6ff2099c6431c091a8e52e245fd
//
// The endpoints below are the public guest routes from that gist. An
// optional per-user cookie session (see lib/pintarnya-session.js) may be
// passed as options.cookie; it is sent only to https://api.pintarnya.com,
// redirects off that origin are refused, and the cookie value never appears
// in errors. Output is an allowlist exactly like the gist's jobOf: employer
// contact fields and account/application/bookmark state are not forwarded.
//
// Deliberately NOT implemented (not in the gist / need a logged-in
// jobseeker account): job detail, company detail, apply, bookmarks. Search
// items already carry the public listing fields, and employerJobs lists a
// company's openings by employer_id.
import { fetchBuffer } from '../http.js'
import { positiveInt } from '../runtime.js'

const BASE = 'https://api.pintarnya.com'
const USER_AGENT = 'okhttp/4.12.0'
// Listing/filter answers are small JSON; cap well below the download limit.
const RESPONSE_LIMIT = 2 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 20000
const MAX_TIMEOUT_MS = 30000
const MAX_COOKIE_LENGTH = 8192
const MAX_QUERY_LENGTH = 200
const MAX_FILTER_LENGTH = 200
const MAX_FILTER_ITEMS = 20
// Filter allowlist from the gist; anything else in options is ignored, so
// callers can never inject arbitrary query parameters (e.g. a jobseeker id).
const FILTER_FIELDS = ['sort', 'age_options', 'gender_options', 'type_of_experience', 'education_level', 'type_of_employment', 'min_salary', 'max_salary', 'employer_id', 'job_category', 'filter_big_brand_highlighted_jobs', 'is_professional_service', 'filter_active_recruiter', 'filter_no_experience', 'type_of_shift', 'type_of_work', 'filter_walk_in_interview', 'province_id', 'city_id']

export class PintarnyaError extends Error {
   constructor(code, message, { status } = {}) {
      super(message)
      this.name = 'PintarnyaError'
      this.code = code
      if (status !== undefined) this.status = status
   }
}
const fail = (code, message, options) => { throw new PintarnyaError(code, message, options) }

// 401/403 with a cookie means the stored session is dead; without one it is
// just a provider refusal. The provider body is never echoed either way.
const statusError = (status, cookie) => cookie && [401, 403].includes(status)
   ? new PintarnyaError('SESSION_EXPIRED', 'Sesi Pintarnya kamu sudah kedaluwarsa atau tidak valid. Silakan login ulang untuk memperbarui sesi.', { status })
   : new PintarnyaError('API_ERROR', `Pintarnya menolak permintaan (HTTP ${status}). Coba lagi nanti.`, { status })

const asOptions = options => {
   if (options == null) return {}
   if (typeof options !== 'object' || Array.isArray(options))
      fail('INVALID_INPUT', 'Opsi Pintarnya harus berupa objek.')
   return options
}

const clampInt = (value, fallback, min, max, label) => {
   if (value === undefined || value === null || value === '') return fallback
   const number = Number(value)
   if (!Number.isFinite(number)) fail('INVALID_INPUT', `${label} harus berupa angka.`)
   return Math.min(max, Math.max(min, Math.floor(number)))
}

const validId = (value, label) => {
   const id = Number(value)
   if ((typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && !/^\d+$/.test(value.trim())) ||
      !Number.isSafeInteger(id) || id <= 0)
      fail('INVALID_INPUT', `${label} harus berupa ID angka positif.`)
   return id
}

// The cookie is validated for shape only (lib/pintarnya-session.js owns the
// strict parsing); its value is never included in an error message.
const cookieOf = options => {
   const { cookie } = options
   if (cookie === undefined || cookie === null || cookie === '') return null
   if (typeof cookie !== 'string' || cookie.length > MAX_COOKIE_LENGTH ||
      /[\u0000-\u001f\u007f]/.test(cookie))
      fail('INVALID_INPUT', 'Sesi Pintarnya tidak valid. Silakan login ulang.')
   return cookie
}

const appendFilter = (query, field, value) => {
   if (value === undefined || value === null || value === '') return
   if (Array.isArray(value)) {
      if (value.length > MAX_FILTER_ITEMS)
         fail('INVALID_INPUT', `Filter ${field} terlalu banyak (maks. ${MAX_FILTER_ITEMS} nilai).`)
      for (const item of value) appendFilter(query, field, item)
      return
   }
   if (typeof value === 'boolean') return query.append(field, String(value))
   if (typeof value === 'number') {
      if (!Number.isFinite(value) || value < 0)
         fail('INVALID_INPUT', `Filter ${field} tidak valid.`)
      return query.append(field, String(value))
   }
   if (typeof value === 'string') {
      const trimmed = value.trim()
      if (!trimmed) return
      if (trimmed.length > MAX_FILTER_LENGTH || /[\u0000-\u001f\u007f]/.test(trimmed))
         fail('INVALID_INPUT', `Filter ${field} tidak valid.`)
      return query.append(field, trimmed)
   }
   fail('INVALID_INPUT', `Filter ${field} tidak valid.`)
}

// All network access goes through the bounded transport (public-URL +
// redirect validation, response cap, deadline). No direct fetch, and no
// error cause is attached: a cause chain could carry request details.
const request = async (path, query, options) => {
   const cookie = cookieOf(options)
   const { fetchImpl, signal } = options
   if (fetchImpl !== undefined && typeof fetchImpl !== 'function')
      fail('INVALID_INPUT', 'fetchImpl harus berupa fungsi fetch.')
   if (signal?.aborted) fail('TIMEOUT', 'Permintaan Pintarnya dibatalkan.')
   const suffix = query.toString() ? `?${query}` : ''
   let result
   try {
      result = await fetchBuffer(`${BASE}${path}${suffix}`, {
         method: 'GET',
         headers: {
            'user-agent': USER_AGENT,
            accept: 'application/json',
            ...(cookie ? { cookie } : {})
         },
         maxBytes: RESPONSE_LIMIT,
         timeoutMs: positiveInt(options.timeoutMs, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS),
         signal,
         fetchImpl,
         readErrorBody: true,
         // The transport already strips credential headers on an origin
         // change; refuse such a redirect outright so the session cookie
         // can only ever reach api.pintarnya.com over HTTPS.
         validateRedirect: target => {
            if (target.protocol !== 'https:' || target.hostname !== 'api.pintarnya.com' || target.port)
               fail('API_ERROR', 'Pintarnya mengalihkan permintaan ke alamat yang tidak aman.')
            return target
         }
      })
   } catch (cause) {
      if (cause instanceof PintarnyaError) throw cause
      const httpStatus = /^HTTP_(\d{3})$/.exec(cause?.code || '')?.[1]
      if (httpStatus) throw statusError(Number(httpStatus), cookie)
      if (signal?.aborted || ['TimeoutError', 'AbortError'].includes(cause?.name))
         fail('TIMEOUT', 'Pintarnya tidak merespons tepat waktu. Coba lagi nanti.')
      if (cause?.code === 'DOWNLOAD_LIMIT')
         fail('API_ERROR', 'Respons Pintarnya melebihi batas ukuran yang diizinkan.')
      if (cause?.code === 'HTTP_REDIRECT')
         fail('API_ERROR', 'Pintarnya mengalihkan permintaan terlalu banyak.')
      fail('NETWORK', 'Pintarnya tidak dapat dihubungi. Periksa koneksi lalu coba lagi.')
   }
   if (signal?.aborted) fail('TIMEOUT', 'Permintaan Pintarnya dibatalkan.')
   let body = null
   try { body = JSON.parse(result.buffer.toString('utf8')) } catch { /* handled below */ }
   if (result.status < 200 || result.status >= 300) throw statusError(result.status, cookie)
   if (!body || typeof body !== 'object' || Array.isArray(body) || body.error ||
      !body.data || typeof body.data !== 'object' || Array.isArray(body.data))
      fail('API_ERROR', 'Pintarnya mengembalikan respons yang tidak valid.', { status: result.status })
   return body.data
}

const named = value => value && typeof value === 'object'
   ? { id: value.id ?? null, name: value.name ?? null }
   : null
const namedList = value => (Array.isArray(value) ? value.map(named).filter(Boolean) : [])
const employerOf = employer => employer && typeof employer === 'object'
   ? { id: employer.id ?? null, name: employer.name ?? null, about: employer.about || '', logoUrl: employer.logo_url || '', isBigBrand: Boolean(employer.is_bigbrand), slug: employer.slug || '' }
   : null
// Field allowlist exactly as the gist's jobOf (missing named ids/names are
// null instead of undefined so the shape survives JSON serialization).
const jobOf = job => !job || typeof job !== 'object' ? null : {
   id: job.id,
   slug: job.slug,
   title: job.title,
   category: named(job.job_category),
   employments: namedList(job.type_of_employments),
   shift: named(job.type_of_shift),
   workType: named(job.type_of_work),
   source: named(job.type_of_source),
   minSalary: job.min_salary,
   maxSalary: job.max_salary,
   minEducation: named(job.min_education_level),
   gender: named(job.gender),
   minAge: job.min_age,
   maxAge: job.max_age,
   yearsOfExperience: job.years_of_experience,
   isVerified: Boolean(job.is_verified),
   totalVacancies: job.total_vacancies,
   publishedAt: job.published_at,
   expiredAt: job.expired_at,
   employer: employerOf(job.employer),
   province: named(job.province),
   city: named(job.city),
   skills: (Array.isArray(job.skills) ? job.skills : [])
      .map(skill => typeof skill === 'string' ? skill : skill?.name)
      .filter(name => typeof name === 'string'),
   documents: namedList(job.documents),
   isUrgentlyNeeded: Boolean(job.is_urgently_needed),
   interviewType: job.interview_type,
   applyQuota: job.apply_quota
}
const jobsOf = data => (Array.isArray(data.list) ? data.list.map(jobOf).filter(Boolean) : [])
const pageOf = (data, page, pageSize) => ({
   items: jobsOf(data),
   page: data.pagination?.page ?? page,
   pageSize: data.pagination?.page_size ?? pageSize,
   totalPage: data.pagination?.total_page ?? null,
   totalData: data.pagination?.total_data ?? null
})

// options: { query, page, pageSize, ...FILTER_FIELDS, cookie, fetchImpl,
// timeoutMs, signal }. page is clamped to 1..10000, pageSize to 1..100.
export const pintarnyaSearchJobs = async (options = {}) => {
   const opts = asOptions(options)
   const page = clampInt(opts.page, 1, 1, 10000, 'page')
   const pageSize = clampInt(opts.pageSize, 10, 1, 100, 'pageSize')
   const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
   if (opts.query !== undefined && opts.query !== null && opts.query !== '') {
      if (typeof opts.query !== 'string' || /[\u0000-\u001f\u007f]/.test(opts.query))
         fail('INVALID_INPUT', 'Kata kunci pencarian tidak valid.')
      const keyword = opts.query.trim().slice(0, MAX_QUERY_LENGTH)
      if (keyword) query.set('search', keyword)
   }
   for (const field of FILTER_FIELDS) appendFilter(query, field, opts[field])
   return pageOf(await request('/api/pk/job', query, opts), page, pageSize)
}

export const pintarnyaSimilarJobs = async (jobId, options = {}) => {
   const id = validId(jobId, 'ID lowongan')
   const data = await request(`/api/pk/similar-job/${id}`, new URLSearchParams(), asOptions(options))
   return jobsOf(data)
}

export const pintarnyaEmployerJobs = async (employerId, options = {}) =>
   pintarnyaSearchJobs({ ...asOptions(options), employer_id: validId(employerId, 'ID perusahaan') })

export const pintarnyaFilters = async (options = {}) => {
   const data = await request('/api/pk/job-filters', new URLSearchParams(), asOptions(options))
   return (Array.isArray(data.list) ? data.list : [])
      .filter(filter => filter && typeof filter === 'object')
      .map(filter => ({
         slug: filter.slug,
         name: filter.name,
         type: filter.filter_type,
         displayType: filter.filter_display_type,
         options: (Array.isArray(filter.options) ? filter.options : [])
            .filter(option => option && typeof option === 'object')
            .map(option => ({
               name: typeof option.name === 'string' ? option.name.trim() : '',
               field: option.field?.name,
               value: option.field?.value
            }))
      }))
}

export const pintarnyaCategories = async (options = {}) => {
   const data = await request('/api/pk/job-category', new URLSearchParams(), asOptions(options))
   return (Array.isArray(data.list) ? data.list : [])
      .filter(category => category && typeof category === 'object')
      .map(category => ({ id: category.id, name: category.name, imageUrl: category.url || '' }))
}

// options: { page, pageSize, cookie, fetchImpl, timeoutMs, signal }.
// pageSize defaults to 100 (gist) and is clamped to 1..200.
export const pintarnyaLocations = async (options = {}) => {
   const opts = asOptions(options)
   const page = clampInt(opts.page, 1, 1, 10000, 'page')
   const pageSize = clampInt(opts.pageSize, 100, 1, 200, 'pageSize')
   const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
   const data = await request('/api/location', query, opts)
   return {
      items: (Array.isArray(data.list) ? data.list : [])
         .filter(place => place && typeof place === 'object')
         .map(place => ({ id: place.id, provinceId: place.province_id, type: place.type, name: place.name, latitude: place.latitude, longitude: place.longitude })),
      page: data.pagination?.page ?? page,
      pageSize: data.pagination?.page_size ?? pageSize,
      totalPage: data.pagination?.total_page ?? null,
      totalData: data.pagination?.total_data ?? null
   }
}

export const pintarnyaSearchSuggestions = async (options = {}) => {
   const data = await request('/api/pk/search-suggestions', new URLSearchParams(), asOptions(options))
   return {
      keywords: Array.isArray(data.keywords) ? [...data.keywords] : [],
      verifiedPartners: (Array.isArray(data.verified_partners) ? data.verified_partners : [])
         .filter(partner => partner && typeof partner === 'object')
         .map(partner => ({ id: partner.id, name: partner.name, logoUrl: partner.logo_url || '', companyId: partner.company_id ?? null })),
      jobCategories: Array.isArray(data.job_categories) ? [...data.job_categories] : []
   }
}

export const pintarnyaMerchandising = async (options = {}) => {
   const data = await request('/api/pk/merchandising', new URLSearchParams(), asOptions(options))
   return (Array.isArray(data.list) ? data.list : [])
      .filter(section => section && typeof section === 'object')
      .map(section => ({ id: section.id, name: section.name, type: section.type, slug: section.slug || '' }))
}
