/**
 * RouterPlus: the second provider this relay can front.
 *
 * RouterPlus is OpenRouter-shaped on the wire but has its own model catalog, its
 * own routing presets and its own provider labels. Everything here is pure except
 * {@link fetchRouterPlusCatalog}, which takes an injected `fetch` exactly as
 * `lib/models-sync.js` and `lib/providers.js` do. Keeping the adapters pure is
 * what lets the Host and the tests agree on every wire value without a network.
 */

import { synthesizeModel } from './models-sync.js'

/** Provider ids this relay knows how to front. */
export const PROVIDER_OPENROUTER = 'openrouter'
export const PROVIDER_ROUTERPLUS = 'routerplus'
export const PROVIDER_IDS = Object.freeze([PROVIDER_OPENROUTER, PROVIDER_ROUTERPLUS])

/** The public RouterPlus site and its keyless model catalog. */
export const ROUTERPLUS_PUBLIC_ORIGIN = 'https://app.routerplus.com'
export const ROUTERPLUS_PUBLIC_MODELS_URL = 'https://app.routerplus.com/api/models.json'

/**
 * The routing controls each named RouterPlus preset sends.
 *
 * `auto` sends nothing: RouterPlus's own cheapest-first order is the default.
 * `cheapest` names the only comparator RouterPlus accepts. `nofallback` keeps the
 * first route. `strict` refuses a route that would drop a request field.
 *
 * @type {Readonly<Record<string, Readonly<Record<string, unknown>>>>}
 */
export const ROUTERPLUS_PRESET_WIRE = Object.freeze({
  auto: Object.freeze({}),
  cheapest: Object.freeze({ sort: 'price' }),
  nofallback: Object.freeze({ allowFallbacks: false }),
  strict: Object.freeze({ requireParameters: true }),
})

/** Preset ids in the order a picker offers them. */
export const ROUTERPLUS_PRESET_IDS = Object.freeze(['auto', 'cheapest', 'nofallback', 'strict'])

/** Largest per-million price cap RouterPlus accepts, inclusive. */
export const ROUTERPLUS_MAX_PRICE_LIMIT = 1_000_000

/** Largest public catalog body this module will parse. */
const ROUTERPLUS_CATALOG_MAX_BYTES = 4 * 1024 * 1024

/** How long one public catalog read may take before it is abandoned. */
const ROUTERPLUS_CATALOG_TIMEOUT_MS = 8_000

/** @param {unknown} value */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A non-empty trimmed string, or null. */
function asText(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text === '' ? null : text
}

/** A finite number >= 0 as an integer, or null. */
function asCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null
}

/** A finite positive integer, or undefined. Numeric strings are coerced, like models-sync. */
function positiveInt(value) {
  const parsed = typeof value === 'string' ? Number(value) : value
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

/** A per-million price as a number, or null. Accepts decimal strings and numbers. */
function asPrice(value) {
  const raw = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return Number.isFinite(raw) && raw >= 0 ? raw : null
}

/**
 * Which provider an upstream URL belongs to, or null for an unknown or invalid URL.
 *
 * The match is on the hostname only, so a path or port cannot smuggle in a name. A
 * suffix match requires the dot, so `notopenrouter.ai` is not OpenRouter.
 *
 * @param {unknown} upstream
 * @returns {'openrouter' | 'routerplus' | null}
 */
export function detectProvider(upstream) {
  let url
  try {
    url = new URL(/** @type {string | URL} */ (upstream))
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) return PROVIDER_OPENROUTER
  if (host === 'routerplus.com' || host.endsWith('.routerplus.com')) return PROVIDER_ROUTERPLUS
  return null
}

/**
 * Coerce a provider id: trimmed and lowercased, or the fallback.
 *
 * @param {unknown} value
 * @param {string} [fallback]
 * @returns {string}
 */
export function normalizeProvider(value, fallback = PROVIDER_OPENROUTER) {
  const candidate = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return PROVIDER_IDS.includes(candidate) ? candidate : fallback
}

/**
 * The provider a configured target points at.
 *
 * An explicit, valid `provider` wins. A target without one detects the provider from
 * its upstream hostname, so an existing RouterPlus target created before the field
 * existed uses the RouterPlus adapter. Unknown hosts fall back to OpenRouter.
 *
 * @param {{ provider?: unknown, upstream?: unknown } | null | undefined} target
 * @param {string} [fallback]
 * @returns {string}
 */
export function providerOfTarget(target, fallback = PROVIDER_OPENROUTER) {
  const explicit = isPlainObject(target) ? normalizeProvider(target.provider, null) : null
  if (explicit !== null) return explicit
  return detectProvider(isPlainObject(target) ? target.upstream : undefined) ?? fallback
}

/**
 * Coerce a RouterPlus preset id, or the fallback.
 *
 * @param {unknown} value
 * @param {string} [fallback]
 * @returns {string}
 */
export function normalizeRouterPlusPreset(value, fallback = 'auto') {
  const candidate = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return ROUTERPLUS_PRESET_IDS.includes(candidate) ? candidate : fallback
}

/**
 * Normalise a `provider.max_price` cap: `{ prompt?, completion? }`, or null.
 *
 * Values must be finite JSON numbers in [0, 1_000_000]. Numeric strings are
 * rejected on purpose: this object is written straight into a request body, and a
 * string would make the gateway refuse the whole request. A present field that is
 * invalid rejects the whole cap rather than silently dropping half of it.
 *
 * @param {unknown} value
 * @returns {{ prompt?: number, completion?: number } | null}
 */
export function normalizeMaxPrice(value) {
  if (!isPlainObject(value)) return null
  /** @type {{ prompt?: number, completion?: number }} */
  const cap = {}
  let found = false
  for (const key of ['prompt', 'completion']) {
    if (!Object.hasOwn(value, key)) continue
    const raw = /** @type {Record<string, unknown>} */ (value)[key]
    if (raw === undefined) continue
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > ROUTERPLUS_MAX_PRICE_LIMIT) return null
    cap[key] = raw === 0 ? 0 : raw
    found = true
  }
  return found ? cap : null
}

/**
 * Build the recipe a RouterPlus request carries for one Session.
 *
 * The shape matches the relay's recipe so the Host can hand it to either provider:
 * fields RouterPlus does not use stay null or empty. A pin is kept beside the
 * preset's own controls; {@link applyRouterPlusRecipe} gives the pin precedence.
 * `pinChosen` mirrors `pin` here, and the Host overwrites it when a chosen pin is
 * withheld from the wire.
 *
 * @param {{ preset?: unknown, pin?: unknown, maxPrice?: unknown }} [options]
 */
export function buildRouterPlusRecipe(options = {}) {
  const source = isPlainObject(options) ? options : {}
  const preset = normalizeRouterPlusPreset(source.preset)
  const wire = ROUTERPLUS_PRESET_WIRE[preset]
  const pin = asText(source.pin)
  return {
    provider: PROVIDER_ROUTERPLUS,
    preset,
    sort: wire.sort ?? null,
    allowFallbacks: wire.allowFallbacks ?? null,
    requireParameters: wire.requireParameters ?? null,
    maxPrice: normalizeMaxPrice(source.maxPrice),
    pin,
    pinChosen: pin,
    serviceTier: null,
    variant: null,
    precision: null,
    quantizations: null,
    tools: [],
  }
}

/** Whether two `only` lists name the same single pin. */
function sameOnly(current, pin) {
  return Array.isArray(current) && current.length === 1 && current[0] === pin
}

/** A list of trimmed non-empty strings, or null when the value is not one. */
function normalizeRouteList(value) {
  if (!Array.isArray(value)) return null
  /** @type {string[]} */
  const list = []
  for (const entry of value) {
    if (typeof entry !== 'string') return null
    const text = entry.trim()
    if (text === '') return null
    list.push(text)
  }
  return list
}

/** Whether an existing array equals a wanted one, element by element. */
function sameStringArray(current, wanted) {
  if (!Array.isArray(current) || current.length !== wanted.length) return false
  for (let index = 0; index < wanted.length; index += 1) {
    if (current[index] !== wanted[index]) return false
  }
  return true
}

/** Whether an existing `max_price` already equals the wanted cap. */
function sameMaxPrice(current, wanted) {
  if (!isPlainObject(current)) return false
  const keys = Object.keys(wanted)
  if (Object.keys(current).length !== keys.length) return false
  for (const key of keys) {
    if (!Object.hasOwn(current, key) || /** @type {Record<string, unknown>} */ (current)[key] !== wanted[key]) return false
  }
  return true
}

/**
 * Apply one RouterPlus recipe to a parsed request body.
 *
 * Only `body.provider` is touched, and only the fields the recipe names. A pin
 * subsumes the other controls: it writes `only` + `allow_fallbacks: false` and
 * removes the fields that would contradict it (`ignore`, `order`, `sort`,
 * `max_price`). Unrelated caller fields survive, including `require_parameters`
 * when the recipe is not strict. Without a pin, nothing is removed: a caller field
 * the recipe did not set stays exactly as the caller sent it.
 *
 * @param {Record<string, any>} body
 * @param {Record<string, any> | null} recipe
 * @returns {boolean} whether the body changed and must be re-serialised
 */
export function applyRouterPlusRecipe(body, recipe) {
  if (!isPlainObject(body) || !isPlainObject(recipe) || recipe.provider !== PROVIDER_ROUTERPLUS) return false

  let provider = isPlainObject(body.provider) ? body.provider : null
  /** @returns {Record<string, any>} */
  const ensureProvider = () => {
    if (provider === null) {
      provider = {}
      body.provider = provider
    }
    return provider
  }

  const pin = asText(recipe.pin)
  if (pin !== null) {
    const target = ensureProvider()
    let changed = false
    if (!sameOnly(target.only, pin)) {
      target.only = [pin]
      changed = true
    }
    if (target.allow_fallbacks !== false) {
      target.allow_fallbacks = false
      changed = true
    }
    for (const key of ['ignore', 'order', 'sort', 'max_price']) {
      if (Object.hasOwn(target, key)) {
        delete target[key]
        changed = true
      }
    }
    if (recipe.requireParameters === true && target.require_parameters !== true) {
      target.require_parameters = true
      changed = true
    }
    return changed
  }

  let changed = false
  if (recipe.sort === 'price' && provider?.sort !== 'price') {
    ensureProvider().sort = 'price'
    changed = true
  }
  if (recipe.allowFallbacks === false && provider?.allow_fallbacks !== false) {
    ensureProvider().allow_fallbacks = false
    changed = true
  }
  if (recipe.requireParameters === true && provider?.require_parameters !== true) {
    ensureProvider().require_parameters = true
    changed = true
  }
  const maxPrice = normalizeMaxPrice(recipe.maxPrice)
  if (maxPrice !== null && !sameMaxPrice(provider?.max_price, maxPrice)) {
    ensureProvider().max_price = { ...maxPrice }
    changed = true
  }
  const order = normalizeRouteList(recipe.order)
  if (order !== null && !sameStringArray(provider?.order, order)) {
    ensureProvider().order = [...order]
    changed = true
  }
  const ignore = normalizeRouteList(recipe.ignore)
  if (ignore !== null && !sameStringArray(provider?.ignore, ignore)) {
    ensureProvider().ignore = [...ignore]
    changed = true
  }
  return changed
}

/**
 * A raw price object copied as reported (decimal strings), or null.
 *
 * @param {unknown} value
 * @returns {Record<string, string> | null}
 */
function normalizePricing(value) {
  return isPlainObject(value) ? { ...value } : null
}

/** A modality list, or null when the field is absent or not an array. */
function normalizeModalities(value) {
  if (!Array.isArray(value)) return null
  const list = []
  for (const entry of value) {
    const text = asText(entry)
    if (text !== null) list.push(text)
  }
  return list
}

/** Routes of one `served_by` entry, copied as reported; null when absent. */
function normalizeRoutes(value) {
  if (!Array.isArray(value)) return null
  const routes = []
  for (const route of value) {
    if (isPlainObject(route)) routes.push({ ...route })
  }
  return routes
}

/**
 * Normalise one public catalog model. Returns null for an entry with no usable id.
 *
 * @param {unknown} raw
 */
function normalizeCatalogModel(raw) {
  if (!isPlainObject(raw)) return null
  const id = asText(raw.id)
  if (id === null) return null

  let providers = null
  if (Array.isArray(raw.providers)) {
    providers = []
    for (const entry of raw.providers) {
      if (!isPlainObject(entry)) continue
      const providerId = asText(entry.id)
      if (providerId === null) continue
      providers.push({
        id: providerId,
        name: asText(entry.name),
        dialect: asText(entry.dialect),
        promptLogging: asText(entry.prompt_logging) ?? asText(entry.promptLogging),
        pricing: normalizePricing(entry.pricing_usd_per_million ?? entry.pricing),
        upstreamId: asText(entry.upstream_id) ?? asText(entry.upstreamId),
        enabled: typeof entry.enabled === 'boolean' ? entry.enabled : null,
      })
    }
  }

  let servedBy = null
  if (Array.isArray(raw.served_by ?? raw.servedBy)) {
    servedBy = []
    for (const entry of /** @type {unknown[]} */ (raw.served_by ?? raw.servedBy)) {
      if (!isPlainObject(entry)) continue
      servedBy.push({
        id: asText(entry.id),
        name: asText(entry.name),
        zdr: typeof entry.zdr === 'boolean' ? entry.zdr : null,
        routes: normalizeRoutes(entry.routes),
      })
    }
  }

  return {
    id,
    displayName: asText(raw.display_name) ?? asText(raw.displayName),
    contextLength: asCount(raw.context_length ?? raw.contextLength),
    maxOutputTokens: asCount(raw.max_output_tokens ?? raw.maxOutputTokens),
    pricing: normalizePricing(raw.pricing_usd_per_million ?? raw.pricing),
    providers,
    servedBy,
    outputModalities: normalizeModalities(raw.output_modalities ?? raw.outputModalities),
    inputModalities: normalizeModalities(raw.input_modalities ?? raw.inputModalities),
  }
}

/**
 * Parse the public RouterPlus catalog.
 *
 * Accepts the raw body (string or Buffer) or an already-parsed object. The byte cap
 * is enforced on raw input before JSON.parse runs. A body without a `models` array
 * is refused, so an error page is never mistaken for an empty catalog. Entries
 * without an id are skipped; every other missing field stays null.
 *
 * @param {unknown} payload
 * @param {number} [maxBytes]
 * @returns {{ models: Array<ReturnType<typeof normalizeCatalogModel>>, total: number }}
 */
export function parseRouterPlusCatalog(payload, maxBytes = ROUTERPLUS_CATALOG_MAX_BYTES) {
  let body = payload
  if (typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array) {
    const size = typeof body === 'string' ? Buffer.byteLength(body, 'utf8') : body.byteLength
    if (size > maxBytes) throw new TypeError(`this RouterPlus catalog is larger than ${maxBytes} bytes`)
    const text = typeof body === 'string' ? body : Buffer.from(body).toString('utf8')
    try {
      body = JSON.parse(text)
    } catch {
      throw new TypeError('this RouterPlus catalog did not answer with JSON')
    }
  }
  if (!isPlainObject(body) || !Array.isArray(body.models)) {
    throw new TypeError('this RouterPlus catalog did not answer with a model listing (no "models" array)')
  }
  const models = []
  for (const entry of body.models) {
    const model = normalizeCatalogModel(entry)
    if (model !== null) models.push(model)
  }
  return { models, total: models.length }
}

/**
 * Whether an output-modality field proves the model is not a chat model.
 *
 * Absent (null/undefined) proves nothing and is allowed. A present list without
 * `text` proves it, and so does a malformed present value.
 */
function excludesText(value) {
  if (value === null || value === undefined) return false
  return !(Array.isArray(value) && value.includes('text'))
}

/**
 * Merge the authenticated RouterPlus listing with the public catalog.
 *
 * The authenticated listing names what the key can call and which modalities each
 * id takes; the public catalog adds context windows, output limits and prices. The
 * route only carries the DSH-safe fields {@link synthesizeModel} emits, never an
 * upstream entry spread wholesale.
 *
 * Alias rows (`rp-` Claude names) carry a truthy `canonical_slug` and are skipped,
 * as are models whose output modality excludes `text`. IDs with or without `/` are
 * accepted.
 *
 * @param {unknown} authPayload `{ data: [...] }` or `{ models: [...] }`
 * @param {unknown} publicCatalog parsed catalog (`{ models }`), an array, or null
 * @param {Record<string, unknown>} [options]
 * @returns {{ models: Array<Record<string, any>>, skipped: number, duplicates: number }}
 */
export function mergeRouterPlusModels(authPayload, publicCatalog, options = {}) {
  if (!isPlainObject(authPayload)) {
    throw new TypeError('this endpoint did not answer with a model listing (no "data" or "models" array)')
  }
  const entries = Array.isArray(authPayload.data)
    ? authPayload.data
    : Array.isArray(authPayload.models)
      ? authPayload.models
      : null
  if (entries === null) {
    throw new TypeError('this endpoint did not answer with a model listing (no "data" or "models" array)')
  }

  const publicModels = Array.isArray(publicCatalog)
    ? publicCatalog
    : isPlainObject(publicCatalog) && Array.isArray(publicCatalog.models)
      ? publicCatalog.models
      : []
  const publicById = new Map()
  for (const model of publicModels) {
    if (!isPlainObject(model)) continue
    const id = asText(model.id)
    if (id === null || publicById.has(id)) continue
    publicById.set(id, model)
  }

  const seen = new Set()
  const models = []
  let skipped = 0
  let duplicates = 0
  for (const entry of entries) {
    if (!isPlainObject(entry)) {
      skipped += 1
      continue
    }
    const id = asText(entry.id)
    if (id === null) {
      skipped += 1
      continue
    }
    if (seen.has(id)) {
      duplicates += 1
      continue
    }
    seen.add(id)
    if (typeof entry.id === 'string' && entry.id.startsWith('rp-') && entry.canonical_slug) {
      skipped += 1
      continue
    }
    const publicModel = publicById.get(id) ?? null
    if (publicModel !== null) {
      const publicOutputs = publicModel.outputModalities ?? publicModel.output_modalities
      if (excludesText(publicOutputs)) {
        skipped += 1
        continue
      }
    }
    if (excludesText(entry.architecture?.output_modalities)) {
      skipped += 1
      continue
    }

    const publicContext = positiveInt(publicModel?.contextLength)
      ?? positiveInt(publicModel?.context_length)
      ?? positiveInt(publicModel?.top_provider?.context_length)
    const authContext = positiveInt(entry.context_length) ?? positiveInt(entry.top_provider?.context_length)
    const contextLength = publicContext ?? authContext
    const publicMax = positiveInt(publicModel?.maxOutputTokens)
      ?? positiveInt(publicModel?.max_output_tokens)
      ?? positiveInt(publicModel?.top_provider?.max_completion_tokens)
    const authMax = positiveInt(entry.max_output_tokens) ?? positiveInt(entry.top_provider?.max_completion_tokens)
    const maxOutputTokens = publicMax ?? authMax
    const publicInputs = publicModel?.inputModalities ?? publicModel?.input_modalities
    const authInputs = entry.architecture?.input_modalities
    const inputModalities = Array.isArray(publicInputs) && publicInputs.length > 0
      ? publicInputs
      : Array.isArray(authInputs) ? authInputs : null
    const source = {
      context_length: contextLength,
      max_output_tokens: maxOutputTokens,
      top_provider: {
        context_length: contextLength,
        max_completion_tokens: maxOutputTokens,
      },
      architecture: { input_modalities: inputModalities },
    }
    models.push(synthesizeModel(id, source))
  }
  return { models, skipped, duplicates }
}

/**
 * Whether a served_by entry's routes reach one provider id.
 *
 * @param {unknown} served
 * @param {string} tag
 */
function servedByReaches(served, tag) {
  if (!isPlainObject(served) || !Array.isArray(served.routes)) return false
  return served.routes.some((route) => isPlainObject(route) && asText(route.via) === tag)
}

/**
 * Provider rows for one public catalog model, shaped like the OpenRouter rows the
 * `/providers` picker already renders.
 *
 * Accepts either the normalized model {@link parseRouterPlusCatalog} returns or the
 * raw public entry. Prices in `pricing_usd_per_million` are already USD per million,
 * so they are parsed, never scaled. Disabled providers are omitted: RouterPlus says
 * a provider with `enabled: false` cannot serve. Facts RouterPlus does not report
 * (uptime, latency, status, region) stay null; `discount` is 0 and `available` is
 * true for every row that remains.
 *
 * @param {any} publicModel
 */
export function routerPlusProviderRows(publicModel) {
  if (!isPlainObject(publicModel) || publicModel.enabled === false) return []
  const providers = Array.isArray(publicModel.providers) ? publicModel.providers : []
  const servedBy = Array.isArray(publicModel.servedBy)
    ? publicModel.servedBy
    : Array.isArray(publicModel.served_by) ? publicModel.served_by : []
  const contextLength = asCount(publicModel.contextLength ?? publicModel.context_length)
  const maxCompletionTokens = asCount(publicModel.maxOutputTokens ?? publicModel.max_output_tokens)
  const rows = []
  for (const provider of providers) {
    if (!isPlainObject(provider) || provider.enabled === false) continue
    const tag = asText(provider.id)
    if (tag === null) continue
    const pricing = isPlainObject(provider.pricing_usd_per_million)
      ? provider.pricing_usd_per_million
      : isPlainObject(provider.pricing) ? provider.pricing : {}
    let zdr = null
    for (const served of servedBy) {
      if (!servedByReaches(served, tag)) continue
      if (served.zdr === true) {
        zdr = true
        break
      }
      if (served.zdr === false) zdr = false
    }
    rows.push({
      tag,
      name: asText(provider.name) ?? tag,
      tier: 'standard',
      precision: 'unknown',
      inputPrice: asPrice(pricing.prompt),
      outputPrice: asPrice(pricing.completion),
      cacheReadPrice: asPrice(pricing.cached_prompt),
      discount: 0,
      contextLength,
      maxCompletionTokens,
      uptime1d: null,
      uptime5m: null,
      uptime30m: null,
      latency: null,
      throughput: null,
      status: null,
      available: true,
      region: null,
      supportedParameters: [],
      promptLogging: asText(provider.promptLogging) ?? asText(provider.prompt_logging),
      dialect: asText(provider.dialect),
      zdr,
    })
  }
  return rows
}

/**
 * Group RouterPlus provider rows for the picker: one `standard` group, or none.
 *
 * @param {unknown} rows
 * @returns {Array<{ id: string, tags: string[] }>}
 */
export function routerPlusProviderGroups(rows) {
  if (!Array.isArray(rows)) return []
  const tags = []
  for (const row of rows) {
    if (!isPlainObject(row)) continue
    const tag = asText(row.tag)
    if (tag !== null) tags.push(tag)
  }
  return tags.length === 0 ? [] : [{ id: 'standard', tags }]
}

/**
 * Read the public RouterPlus catalog over HTTP.
 *
 * The caller injects `fetch`; this never reaches for the global one. Redirects are
 * not followed, the body is byte-capped before parsing, and the read is bounded by
 * `timeoutMs`. Returns the normalized models with the URL and fetch time.
 *
 * @param {{ fetch?: typeof globalThis.fetch, timeoutMs?: number, maxBytes?: number }} options
 * @returns {Promise<{ url: string, models: any[], total: number, fetchedAt: number }>}
 */
export async function fetchRouterPlusCatalog(options = {}) {
  const doFetch = options?.fetch
  if (typeof doFetch !== 'function') {
    throw new TypeError('fetchRouterPlusCatalog requires an injected fetch function')
  }
  const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs >= 0
    ? options.timeoutMs
    : ROUTERPLUS_CATALOG_TIMEOUT_MS
  const maxBytes = typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes >= 0
    ? options.maxBytes
    : ROUTERPLUS_CATALOG_MAX_BYTES
  const url = ROUTERPLUS_PUBLIC_MODELS_URL
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timeoutError = new Error(`${url} timed out after ${timeoutMs} ms`)
  let timer = null
  let timedOut = false
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      if (controller !== null) controller.abort()
      reject(timeoutError)
    }, timeoutMs)
  })
  try {
    let response
    try {
      response = await Promise.race([
        doFetch(url, {
          method: 'GET',
          headers: { accept: 'application/json' },
          redirect: 'manual',
          signal: controller === null ? undefined : controller.signal,
        }),
        timeout,
      ])
    } catch (error) {
      if (timedOut) throw timeoutError
      throw error
    }
    if (response === null || typeof response !== 'object') {
      throw new TypeError(`${url} did not return a response`)
    }
    if (response.ok !== true) throw new Error(`${url} answered ${response.status}`)
    if (typeof response.text !== 'function') throw new TypeError(`${url} did not return a readable response`)
    let text
    try {
      text = await Promise.race([response.text(), timeout])
    } catch (error) {
      if (timedOut) throw timeoutError
      throw error
    }
    const parsed = parseRouterPlusCatalog(text, maxBytes)
    return { url, models: parsed.models, total: parsed.total, fetchedAt: Date.now() }
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}
