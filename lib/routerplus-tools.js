/**
 * RouterPlus server tools: the static catalog, parameter validation, and the
 * public catalog reader, with no I/O except the one bounded catalog fetch.
 *
 * RouterPlus runs seven server tools itself when a request names them in
 * `tools[]` — `tako:search`, `parallel:search`, and the rest. This module
 * describes the accepted parameters and adapts RouterPlus's public tools
 * catalog to the OpenRouter catalog shape the pickers already render.
 */

/** Public RouterPlus tools catalog. */
export const ROUTERPLUS_PUBLIC_TOOLS_URL = 'https://app.routerplus.com/api/tools.json'

/** How long one catalog read may take before it is abandoned. */
const ROUTERPLUS_TOOLS_TIMEOUT_MS = 8_000

/** Largest tools catalog this plugin will read. */
const ROUTERPLUS_TOOLS_MAX_BYTES = 512 * 1024

/** The API formats every RouterPlus server tool supports. */
const ROUTERPLUS_TOOL_API_FORMATS = ['chat-completions', 'responses', 'anthropic-messages']

/** All RouterPlus server tool ids, in display order. */
export const ROUTERPLUS_TOOL_IDS = [
  'tako:search',
  'parallel:search',
  'parallel:extract',
  'parallel:image_search',
  'parallel:place_search',
  'parallel:decisions',
  'parallel:research',
]

/** Static definitions of the seven RouterPlus server tools. */
export const ROUTERPLUS_TOOL_DEFINITIONS = [
  {
    id: 'tako:search',
    name: 'Tako Search',
    summary: 'Live sourced data and web results from Tako.',
    docsUrl: 'https://app.routerplus.com/docs/tako-search',
    parametersSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        max_uses: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          default: 5,
          description: 'Maximum searches in one request.',
        },
        sources: {
          type: 'array',
          items: { type: 'string', enum: ['data', 'web'] },
          minItems: 1,
          uniqueItems: true,
          default: ['data', 'web'],
          description: 'Sources to search: Tako data cards, web results, or both.',
        },
        count: {
          type: 'integer',
          minimum: 1,
          maximum: 5,
          default: 3,
          description: 'Results per source for each search.',
        },
        effort: {
          type: 'string',
          enum: ['instant', 'fast'],
          default: 'fast',
          description: 'Tako search effort.',
        },
      },
    },
  },
  {
    id: 'parallel:search',
    name: 'Parallel Search',
    summary: 'Web search with page excerpts from Parallel.',
    docsUrl: 'https://app.routerplus.com/docs/parallel-search',
    parametersSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        max_uses: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          default: 5,
          description: 'Maximum searches in one request.',
        },
        mode: {
          type: 'string',
          enum: ['turbo', 'fast', 'basic', 'advanced'],
          default: 'fast',
          description: 'Parallel search mode.',
        },
        max_results: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          default: 5,
          description: 'Results per search.',
        },
      },
    },
  },
  {
    id: 'parallel:extract',
    name: 'Parallel Extract',
    summary: 'Read web pages and return the excerpts that matter.',
    docsUrl: 'https://app.routerplus.com/docs/parallel-search',
    parametersSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        max_uses: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          default: 3,
          description: 'Maximum extract calls in one request.',
        },
        max_urls: {
          type: 'integer',
          minimum: 1,
          maximum: 5,
          default: 3,
          description: 'URLs read per call.',
        },
      },
    },
  },
  {
    id: 'parallel:image_search',
    name: 'Parallel Image Search',
    summary: 'Search the web for images with source pages and sizes.',
    docsUrl: 'https://app.routerplus.com/docs/parallel-search',
    parametersSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        max_uses: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          default: 3,
          description: 'Maximum image searches in one request.',
        },
        mode: {
          type: 'string',
          enum: ['fast', 'advanced'],
          default: 'fast',
          description: 'Parallel image search mode.',
        },
        max_results: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          default: 10,
          description: 'Results per call.',
        },
      },
    },
  },
  {
    id: 'parallel:place_search',
    name: 'Parallel Place Search',
    summary: 'Search for places near a location.',
    docsUrl: 'https://app.routerplus.com/docs/parallel-search',
    parametersSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        max_uses: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          default: 3,
          description: 'Maximum place searches in one request.',
        },
        mode: {
          type: 'string',
          enum: ['fast', 'advanced'],
          default: 'fast',
          description: 'Parallel place search mode.',
        },
        max_results: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          default: 10,
          description: 'Results per call.',
        },
      },
    },
  },
  {
    id: 'parallel:decisions',
    name: 'Parallel Decisions',
    summary: 'Get grounded answers to typed questions with citations.',
    docsUrl: 'https://app.routerplus.com/docs/parallel-search',
    parametersSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        max_uses: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          default: 3,
          description: 'Maximum decisions calls in one request.',
        },
        max_questions: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          default: 10,
          description: 'Questions per call.',
        },
      },
    },
  },
  {
    id: 'parallel:research',
    name: 'Parallel Research',
    summary: 'Get a cited answer to one research question.',
    docsUrl: 'https://app.routerplus.com/docs/parallel-research',
    parametersSchema: {
      type: 'object',
      additionalProperties: false,
      description: 'Runs one cited research question. max_uses times the per-call timeout (30s at low effort, 50s at medium effort) must not exceed 100 seconds.',
      properties: {
        max_uses: {
          type: 'integer',
          minimum: 1,
          maximum: 3,
          default: 1,
          description: 'Maximum research calls in one request.',
        },
        max_effort: {
          type: 'string',
          enum: ['low', 'medium'],
          default: 'medium',
          description: 'Research effort. Higher effort takes longer.',
        },
      },
    },
  },
]

const DEFINITIONS_BY_ID = new Map(ROUTERPLUS_TOOL_DEFINITIONS.map((definition) => [definition.id, definition]))

const INVALID = Symbol('invalid')

/** @param {unknown} value */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** @param {unknown} value */
function asText(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/** @param {unknown} value */
function httpUrl(value) {
  const text = asText(value)
  if (text === null) return null
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:' ? text : null
  } catch {
    return null
  }
}

/** @param {unknown} value */
function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

/** @param {unknown} value */
function clonePrices(value) {
  if (!Array.isArray(value)) return []
  return value.filter(isPlainObject).map((price) => ({ ...price }))
}

/**
 * Whether a value is a RouterPlus server tool id this plugin accepts.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRouterPlusToolId(value) {
  return typeof value === 'string' && ROUTERPLUS_TOOL_IDS.includes(value)
}

/** @param {number} minimum @param {number} maximum */
function integerBetween(minimum, maximum) {
  return (value) => (
    typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= maximum ? value : INVALID
  )
}

/** @param {readonly string[]} values */
function oneOf(values) {
  return (value) => (typeof value === 'string' && values.includes(value) ? value : INVALID)
}

/** @param {unknown} value */
function normalizeSources(value) {
  if (!Array.isArray(value) || value.length === 0) return INVALID
  const seen = new Set()
  const sources = []
  for (const item of value) {
    if (item !== 'data' && item !== 'web') return INVALID
    if (seen.has(item)) return INVALID
    seen.add(item)
    sources.push(item)
  }
  return sources
}

const TOOL_PARAMETER_VALIDATORS = {
  'tako:search': {
    max_uses: integerBetween(1, 10),
    sources: normalizeSources,
    count: integerBetween(1, 5),
    effort: oneOf(['instant', 'fast']),
  },
  'parallel:search': {
    max_uses: integerBetween(1, 10),
    mode: oneOf(['turbo', 'fast', 'basic', 'advanced']),
    max_results: integerBetween(1, 10),
  },
  'parallel:extract': {
    max_uses: integerBetween(1, 10),
    max_urls: integerBetween(1, 5),
  },
  'parallel:image_search': {
    max_uses: integerBetween(1, 10),
    mode: oneOf(['fast', 'advanced']),
    max_results: integerBetween(1, 20),
  },
  'parallel:place_search': {
    max_uses: integerBetween(1, 10),
    mode: oneOf(['fast', 'advanced']),
    max_results: integerBetween(1, 20),
  },
  'parallel:decisions': {
    max_uses: integerBetween(1, 10),
    max_questions: integerBetween(1, 20),
  },
  'parallel:research': {
    max_uses: integerBetween(1, 3),
    max_effort: oneOf(['low', 'medium']),
  },
}

/**
 * One tool's parameters, normalised to the accepted fields.
 *
 * Unknown and invalid fields are dropped. For `parallel:research`, `max_uses` is
 * clamped to the largest value that fits the 100-second effort budget. The result
 * is a fresh object, or null when no valid field remains. The input is never mutated.
 *
 * @param {unknown} id
 * @param {unknown} value
 * @returns {Record<string, unknown> | null}
 */
export function normalizeRouterPlusToolParameters(id, value) {
  if (!isRouterPlusToolId(id) || !isPlainObject(value)) return null
  const validators = TOOL_PARAMETER_VALIDATORS[id]
  const out = {}
  for (const [key, validate] of Object.entries(validators)) {
    if (!Object.hasOwn(value, key)) continue
    const next = validate(value[key])
    if (next !== INVALID) out[key] = next
  }
  if (id === 'parallel:research') {
    const effort = out.max_effort ?? 'medium'
    const allowedUses = effort === 'low' ? 3 : 2
    if (out.max_uses !== undefined && out.max_uses > allowedUses) out.max_uses = allowedUses
  }
  return Object.keys(out).length > 0 ? out : null
}

/** @param {unknown} row */
function catalogToolOf(row) {
  if (!isPlainObject(row) || row.kind !== 'server_tool') return null
  if (typeof row.call !== 'string' || !isRouterPlusToolId(row.call)) return null
  const definition = DEFINITIONS_BY_ID.get(row.call)
  if (definition === undefined) return null
  return {
    id: row.call,
    name: asText(row.name) ?? definition.name,
    summary: definition.summary,
    supportedApiFormats: ROUTERPLUS_TOOL_API_FORMATS.slice(),
    parametersSchema: cloneJson(definition.parametersSchema),
    engines: [],
    defaultEngine: null,
    fallbackEngine: null,
    docsUrl: httpUrl(row.docs) ?? httpUrl(row.docsUrl) ?? definition.docsUrl,
    prices: clonePrices(row.prices),
    free: typeof row.free === 'boolean' ? row.free : false,
  }
}

/**
 * Read a RouterPlus `tools.json` body into the OpenRouter catalog shape.
 *
 * Accepts raw text, a Buffer, or an already-parsed body. Only server tools
 * whose `call` is one of the seven known ids are kept; route entries and
 * duplicates are ignored.
 *
 * @param {unknown} payload
 * @param {number} [maxBytes=ROUTERPLUS_TOOLS_MAX_BYTES]
 * @returns {{ tools: Array<ReturnType<typeof catalogToolOf>>, total: number }}
 * @throws {TypeError} when the body is too large, not JSON, or not a tools catalog
 */
export function parseRouterPlusToolsCatalog(payload, maxBytes = ROUTERPLUS_TOOLS_MAX_BYTES) {
  const limit = typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes >= 0 ? maxBytes : ROUTERPLUS_TOOLS_MAX_BYTES
  let body = payload
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    const rawBytes = typeof body === 'string' ? Buffer.byteLength(body, 'utf8') : body.length
    if (rawBytes > limit) {
      throw new TypeError(`the RouterPlus tools catalog is larger than ${limit} bytes`)
    }
    const text = typeof body === 'string' ? body : body.toString('utf8')
    try {
      body = JSON.parse(text)
    } catch {
      throw new TypeError('this endpoint did not answer with JSON')
    }
  }
  if (!isPlainObject(body) || !Array.isArray(body.tools)) {
    throw new TypeError('this endpoint did not answer with a RouterPlus tools catalog (no "tools" array)')
  }
  const tools = []
  const seen = new Set()
  for (const row of body.tools) {
    const tool = catalogToolOf(row)
    if (tool === null || seen.has(tool.id)) continue
    seen.add(tool.id)
    tools.push(tool)
  }
  return { tools, total: tools.length }
}

/**
 * Read the RouterPlus public tools catalog. Redirects are not followed.
 *
 * @param {{ fetch?: typeof globalThis.fetch, timeoutMs?: number, maxBytes?: number }} [options]
 * @returns {Promise<{ url: string, tools: Array<ReturnType<typeof catalogToolOf>>, fetchedAt: number }>}
 */
export async function fetchRouterPlusToolsCatalog(options = {}) {
  const url = ROUTERPLUS_PUBLIC_TOOLS_URL
  const source = isPlainObject(options) ? options : {}
  const doFetch = typeof source.fetch === 'function' ? source.fetch : globalThis.fetch
  if (typeof doFetch !== 'function') throw new TypeError('no fetch implementation is available in this runtime')
  const timeoutMs =
    typeof source.timeoutMs === 'number' && Number.isFinite(source.timeoutMs) && source.timeoutMs > 0
      ? source.timeoutMs
      : ROUTERPLUS_TOOLS_TIMEOUT_MS
  const maxBytes =
    typeof source.maxBytes === 'number' && Number.isFinite(source.maxBytes) && source.maxBytes >= 0
      ? source.maxBytes
      : ROUTERPLUS_TOOLS_MAX_BYTES
  const headers = { accept: 'application/json' }
  let response
  try {
    response = await doFetch(url, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    throw new Error(`could not reach ${url}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response || !response.ok) {
    const status = response && typeof response.status === 'number' ? response.status : 'an invalid response'
    throw new Error(`${url} answered ${status}`)
  }
  let text
  try {
    text = await response.text()
  } catch (error) {
    throw new Error(`could not read ${url}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof text !== 'string') throw new Error(`${url} did not answer with text`)
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error(`${url} answered with more than ${maxBytes} bytes`)
  }
  const catalog = parseRouterPlusToolsCatalog(text, maxBytes)
  return { url, tools: catalog.tools, fetchedAt: Date.now() }
}
