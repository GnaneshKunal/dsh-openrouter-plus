/**
 * OpenRouter server tools: the catalog, the config, and the wire merge, with no I/O
 * except the one bounded catalog read.
 *
 * OpenRouter runs a set of tools itself when a request names them in `tools[]` —
 * `openrouter:web_search`, `openrouter:web_fetch`, `openrouter:datetime` and the rest.
 * The plugin lets a Session choose which of them ride its requests. The relay only
 * merges the chosen entries into the body's `tools` array; the Host owns the catalog
 * (read from `GET <upstream>/tools`), the profile defaults and the per-Session choice.
 *
 * Everything here is pure except {@link fetchToolsCatalog}, which takes an injected
 * fetch so tests never touch the network.
 */

import { isRouterPlusToolId, normalizeRouterPlusToolParameters } from './routerplus-tools.js'

/** Largest server-tools catalog this plugin will read. The live catalog is ~40 KB. */
export const TOOLS_MAX_BYTES = 512 * 1024

/** How long one catalog read may take before it is abandoned. */
export const TOOLS_TIMEOUT_MS = 8_000

/** How long a catalog answer is reused before the Host reads it again. */
export const TOOLS_TTL_MS = 10 * 60 * 1000

/** The shape of an OpenRouter server tool id: `openrouter:<slug>`. */
export const SERVER_TOOL_ID = /^openrouter:[a-z0-9][a-z0-9_-]{0,63}$/

/** Most tools one Session or the profile default may enable at once. */
export const SERVER_TOOL_LIMIT = 32

/** Largest serialised `parameters` object accepted for one tool. */
export const SERVER_TOOL_PARAM_MAX_BYTES = 16 * 1024

/** The API formats the catalog uses. */
export const TOOL_API_FORMATS = Object.freeze(['chat-completions', 'responses', 'anthropic-messages'])

/** @param {unknown} value */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** @param {unknown} value */
function asText(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/**
 * Whether a value is a server tool id this plugin will write into a request body
 * for the given provider. An unknown provider accepts nothing.
 *
 * @param {unknown} value
 * @param {'openrouter' | 'routerplus' | string} [provider='openrouter']
 * @returns {boolean}
 */
export function isServerToolId(value, provider = 'openrouter') {
  if (provider === 'routerplus') return isRouterPlusToolId(value)
  if (provider === 'openrouter') return typeof value === 'string' && SERVER_TOOL_ID.test(value)
  return false
}

/**
 * Copy one JSON-safe value, dropping anything that cannot ride a request body.
 *
 * Prototype-polluting keys are dropped rather than copied: the value comes from a
 * hand-edited config row or a control body, and `JSON.parse` alone does not make
 * `__proto__` safe to merge into a parsed request body.
 *
 * @param {unknown} value
 * @param {number} depth
 * @returns {unknown}
 */
function sanitizeValue(value, depth) {
  if (value === null) return null
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string') return value.length > 4000 ? value.slice(0, 4000) : value
  if (depth >= 8) return undefined
  if (Array.isArray(value)) {
    const out = []
    for (const item of value.slice(0, 100)) {
      const next = sanitizeValue(item, depth + 1)
      if (next !== undefined) out.push(next)
    }
    return out
  }
  if (isPlainObject(value)) {
    const out = {}
    let count = 0
    for (const [key, item] of Object.entries(value)) {
      if (count >= 64) break
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
      const next = sanitizeValue(item, depth + 1)
      if (next === undefined) continue
      out[key] = next
      count += 1
    }
    return out
  }
  return undefined
}

/**
 * One tool's `parameters` object, normalised. An empty object is `null`: sending
 * `parameters: {}` is not the same as sending none, and the catalog treats an absent
 * object as "use the defaults".
 *
 * @param {unknown} value
 * @returns {Record<string, unknown> | null}
 */
export function normalizeToolParameters(value) {
  if (!isPlainObject(value)) return null
  const clean = sanitizeValue(value, 0)
  if (!isPlainObject(clean) || Object.keys(clean).length === 0) return null
  let text
  try {
    text = JSON.stringify(clean)
  } catch {
    return null
  }
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > SERVER_TOOL_PARAM_MAX_BYTES) return null
  return /** @type {Record<string, unknown>} */ (clean)
}

/**
 * The profile's server-tools preference: which tools a Session inherits, and the
 * parameters each tool is sent with.
 *
 * A bare array is accepted as the whole setting (the default list), because a
 * hand-edited row should read the same as the page's write. Unknown ids and
 * malformed parameter objects are dropped rather than guessed at.
 *
 * @param {unknown} raw
 * @param {'openrouter' | 'routerplus' | string} [provider='openrouter']
 * @returns {{ default: string[], parameters: Record<string, Record<string, unknown>> }}
 */
export function normalizeServerTools(raw, provider = 'openrouter') {
  const source = Array.isArray(raw) ? { default: raw } : isPlainObject(raw) ? raw : {}
  const wanted = Array.isArray(source.default) ? source.default : []
  const seen = new Set()
  const defaults = []
  for (const id of wanted) {
    if (!isServerToolId(id, provider) || seen.has(id)) continue
    seen.add(id)
    defaults.push(id)
    if (defaults.length >= SERVER_TOOL_LIMIT) break
  }
  /** @type {Record<string, Record<string, unknown>>} */
  const parameters = {}
  if (isPlainObject(source.parameters)) {
    let count = 0
    for (const [id, value] of Object.entries(source.parameters)) {
      if (count >= SERVER_TOOL_LIMIT) break
      if (!isServerToolId(id, provider)) continue
      const clean =
        provider === 'routerplus' ? normalizeRouterPlusToolParameters(id, value) : normalizeToolParameters(value)
      if (clean === null || Object.keys(clean).length === 0) continue
      parameters[id] = clean
      count += 1
    }
  }
  return { default: defaults, parameters }
}

/**
 * One catalog row, normalised. Only active tools are kept: a retired tool would
 * answer a 400 upstream, and offering it in a picker would be a trap.
 *
 * @param {unknown} row
 * @returns {object | null}
 */
function toolOf(row) {
  if (!isPlainObject(row)) return null
  const id = asText(row.id)
  if (id === null || !isServerToolId(id)) return null
  const status = asText(row.status)
  if (status !== null && status !== 'active') return null
  const formats = Array.isArray(row.supported_api_formats)
    ? row.supported_api_formats.filter((format) => typeof format === 'string' && TOOL_API_FORMATS.includes(format))
    : []
  const engines = Array.isArray(row.engines)
    ? row.engines.filter(isPlainObject).map((engine) => ({
        id: asText(engine.id),
        executedBy: asText(engine.executed_by),
        dataRegions: Array.isArray(engine.data_regions)
          ? engine.data_regions.filter((region) => typeof region === 'string')
          : [],
      }))
    : []
  const docsUrl = asText(row.docs_url)
  return {
    id,
    name: asText(row.name) ?? id,
    summary: asText(row.summary) ?? '',
    supportedApiFormats: formats,
    parametersSchema: isPlainObject(row.parameters_schema) ? row.parameters_schema : null,
    engines,
    defaultEngine: asText(row.default_engine),
    fallbackEngine: asText(row.fallback_engine),
    docsUrl: docsUrl !== null && /^https?:\/\//i.test(docsUrl) ? docsUrl : null,
  }
}

/**
 * Read a `GET <upstream>/tools` body into the catalog the pickers render.
 *
 * Accepts raw text or an already-parsed body, like the endpoint listing reader.
 *
 * @param {unknown} payload
 * @param {number} [maxBytes=TOOLS_MAX_BYTES]
 * @returns {{ tools: Array<ReturnType<typeof toolOf>>, total: number }}
 * @throws {TypeError} when the body is too large or is not a tools catalog
 */
export function parseToolsCatalog(payload, maxBytes = TOOLS_MAX_BYTES) {
  let body = payload
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    const text = typeof body === 'string' ? body : body.toString('utf8')
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new TypeError(`the server-tools catalog is larger than ${maxBytes} bytes`)
    }
    try {
      body = JSON.parse(text)
    } catch {
      throw new TypeError('this endpoint did not answer with JSON')
    }
  }
  const data = isPlainObject(body) ? body.data : undefined
  if (!Array.isArray(data)) {
    throw new TypeError('this endpoint did not answer with a server-tools catalog (no "data" array)')
  }
  const tools = []
  const seen = new Set()
  for (const row of data) {
    const tool = toolOf(row)
    if (tool === null || seen.has(tool.id)) continue
    seen.add(tool.id)
    tools.push(tool)
  }
  return { tools, total: tools.length }
}

/**
 * The `tools[]` entries a Session's chosen ids expand to, with their configured
 * parameters. The result is a fresh copy, so the relay can write it into a body
 * without sharing state with the config.
 *
 * @param {readonly string[]} ids
 * @param {Record<string, Record<string, unknown>>} parameters
 * @param {'openrouter' | 'routerplus' | string} [provider='openrouter']
 * @returns {Array<{ type: string, parameters?: Record<string, unknown> }>}
 */
export function toolEntries(ids, parameters, provider = 'openrouter') {
  const entries = []
  for (const id of Array.isArray(ids) ? ids : []) {
    if (!isServerToolId(id, provider)) continue
    const entry = { type: id }
    const params = isPlainObject(parameters) ? parameters[id] : undefined
    if (provider === 'routerplus') {
      const clean = normalizeRouterPlusToolParameters(id, params)
      if (clean !== null && Object.keys(clean).length > 0) entry.parameters = clean
    } else if (isPlainObject(params) && Object.keys(params).length > 0) {
      entry.parameters = JSON.parse(JSON.stringify(params))
    }
    entries.push(entry)
  }
  return entries
}

/**
 * Merge server-tool entries into a body's existing `tools` array.
 *
 * The caller's own tools (function tools, or server tools the client sent itself)
 * are preserved. A server tool the Session selected replaces an entry with the same
 * `type`, so the configured parameters win; a tool the Session did not select is
 * left exactly as the client wrote it. A non-array `tools` value is never touched:
 * the relay does not police fields it did not write.
 *
 * @param {unknown} current the body's `tools` value
 * @param {readonly { type: string, parameters?: Record<string, unknown> }[]} entries
 * @param {'openrouter' | 'routerplus' | string} [provider='openrouter']
 * @returns {{ tools: unknown, changed: boolean }}
 */
export function mergeServerTools(current, entries, provider = 'openrouter') {
  if (!Array.isArray(entries) || entries.length === 0) return { tools: current, changed: false }
  if (current !== undefined && !Array.isArray(current)) return { tools: current, changed: false }
  const list = Array.isArray(current) ? current.slice() : []
  let changed = false
  for (const entry of entries) {
    if (!isPlainObject(entry) || !isServerToolId(entry.type, provider)) continue
    const desired = { type: entry.type }
    if (provider === 'routerplus') {
      const clean = normalizeRouterPlusToolParameters(entry.type, entry.parameters)
      if (clean !== null && Object.keys(clean).length > 0) desired.parameters = clean
    } else if (isPlainObject(entry.parameters) && Object.keys(entry.parameters).length > 0) {
      desired.parameters = entry.parameters
    }
    const index = list.findIndex((item) => isPlainObject(item) && item.type === entry.type)
    if (index === -1) {
      list.push(desired)
      changed = true
      continue
    }
    if (JSON.stringify(list[index]) !== JSON.stringify(desired)) {
      list[index] = desired
      changed = true
    }
  }
  return { tools: list, changed }
}

/**
 * Write the selected server tools into a parsed request body.
 *
 * @param {Record<string, unknown>} body
 * @param {readonly { type: string, parameters?: Record<string, unknown> }[]} entries
 * @param {'openrouter' | 'routerplus' | string} [provider='openrouter']
 * @returns {boolean} whether the body changed and must be re-serialised
 */
export function applyServerTools(body, entries, provider = 'openrouter') {
  const merged = mergeServerTools(body.tools, entries, provider)
  if (!merged.changed) return false
  body.tools = merged.tools
  return true
}

/**
 * The catalog API format a provider row's `api` names, or null when it is unknown.
 *
 * @param {unknown} api
 * @returns {string | null}
 */
export function apiFormatOf(api) {
  const text = typeof api === 'string' ? api.trim().toLowerCase() : ''
  if (text === 'openai-completions' || text === 'chat-completions') return 'chat-completions'
  if (text === 'openai-responses' || text === 'responses') return 'responses'
  if (text === 'anthropic-messages' || text === 'messages') return 'anthropic-messages'
  return null
}

/**
 * Whether a catalog tool can ride a route whose provider row declares `api`.
 * An unknown API or a tool with no declared formats is admitted rather than hidden.
 *
 * @param {{ supportedApiFormats?: unknown }} tool
 * @param {unknown} api
 * @returns {boolean}
 */
export function toolSupportsApi(tool, api) {
  const format = apiFormatOf(api)
  if (format === null) return true
  const formats = isPlainObject(tool) && Array.isArray(tool.supportedApiFormats) ? tool.supportedApiFormats : []
  if (formats.length === 0) return true
  return formats.includes(format)
}

/**
 * Read the server-tools catalog from an OpenRouter-compatible upstream.
 *
 * `authorization` is the caller's own `Authorization` value, forwarded verbatim for
 * this one read and stored nowhere. The endpoint requires a key; without one the
 * caller gets a clear error rather than an empty catalog.
 *
 * @param {string} upstream the relay's upstream, e.g. 'https://openrouter.ai/api/v1'
 * @param {{ fetch?: typeof globalThis.fetch, authorization?: string | null, timeoutMs?: number, maxBytes?: number }} [options]
 * @returns {Promise<{ url: string, tools: Array<ReturnType<typeof toolOf>>, fetchedAt: number }>}
 */
export async function fetchToolsCatalog(upstream, options = {}) {
  const base = typeof upstream === 'string' ? upstream.trim().replace(/\/+$/, '') : ''
  if (!/^https?:\/\/\S+$/i.test(base)) {
    throw new TypeError(`the relay upstream is not an absolute http(s) URL: ${JSON.stringify(String(upstream ?? ''))}`)
  }
  const url = `${base}/tools`
  const doFetch = typeof options.fetch === 'function' ? options.fetch : globalThis.fetch
  if (typeof doFetch !== 'function') throw new TypeError('no fetch implementation is available in this runtime')
  const headers = { accept: 'application/json' }
  if (typeof options.authorization === 'string' && options.authorization.trim() !== '') {
    headers.authorization = options.authorization
  }
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? Number(options.maxBytes) : TOOLS_MAX_BYTES
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? Number(options.timeoutMs) : TOOLS_TIMEOUT_MS
  let response
  try {
    response = await doFetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    throw new Error(`could not reach ${url}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error(`${url} answered with more than ${maxBytes} bytes`)
  }
  const catalog = parseToolsCatalog(text, maxBytes)
  return { url, tools: catalog.tools, fetchedAt: Date.now() }
}
