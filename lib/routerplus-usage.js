/**
 * RouterPlus usage and generation adapters.
 *
 * RouterPlus exposes two read-only ledger endpoints: `GET /v1/usage` (balance and
 * recent attempts) and `GET /v1/generation?id=<requestId>` (the per-attempt audit of
 * one request). This module parses those bodies and backfills a relay record from the
 * generation audit. Everything here is pure: no network, no clock, no globals beyond
 * `Buffer` and `JSON`.
 *
 * Both parsers accept an already-parsed object, a JSON string or a Buffer. Raw inputs
 * are size-capped before `JSON.parse` runs so a huge body is refused before it is
 * decoded. A malformed row never throws: unknown fields become `null` or their empty
 * default, and only a payload that is not an object with the required shape is
 * rejected.
 */

/** Largest raw generation audit this adapter will decode. */
const GENERATION_MAX_BYTES = 4 * 1024 * 1024

/** Largest raw usage body this adapter will decode. */
const USAGE_MAX_BYTES = 2 * 1024 * 1024

/** @param {unknown} value */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A non-empty string, trimmed; anything else is `null`. RouterPlus writes `""` for
 * `error_code` on a successful attempt and `null` for fields it does not know.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function asText(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text === '' ? null : text
}

/**
 * A finite number, or `null`. Used for fields where zero is a real value and a
 * negative number would be nonsense (costs, token counts, limits).
 *
 * @param {unknown} value
 * @returns {number | null}
 */
function toNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * A finite number without a sign guard. Balance fields are a subtraction, so a
 * negative balance is still a number, not a malformed field.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
function toFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * A token count. Provider counts are integers; a fractional value is rounded the
 * same way the relay's own usage sniffer rounds one.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
function toCount(value) {
  const number = toNumber(value)
  return number === null ? null : Math.round(number)
}

/**
 * A dispatch number: a non-negative integer. `null` for anything else.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
function toInteger(value) {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0
    ? value
    : null
}

/**
 * Round a USD total the way `lib/metrics.js` rounds money, so a sum of ledger rows
 * does not carry floating-point noise into the record.
 *
 * @param {number} value
 * @returns {number}
 */
function roundMoney(value) {
  return Math.round(value * 1e9) / 1e9
}

/**
 * Decode a parsed value or a raw JSON body, enforcing the byte cap before parsing.
 *
 * @param {unknown} payload
 * @param {number} maxBytes
 * @param {string} label
 * @returns {unknown}
 */
function decodePayload(payload, maxBytes, label) {
  if (typeof payload === 'string') {
    if (Buffer.byteLength(payload, 'utf8') > maxBytes) {
      throw new Error(`${label} payload exceeds ${maxBytes} bytes`)
    }
    return JSON.parse(payload)
  }
  if (Buffer.isBuffer(payload)) {
    if (payload.length > maxBytes) {
      throw new Error(`${label} payload exceeds ${maxBytes} bytes`)
    }
    return JSON.parse(payload.toString('utf8'))
  }
  return payload
}

/**
 * Sum the numeric values of one field across attempts. `null` when no attempt
 * carried a numeric value; zero stays zero.
 *
 * @param {Array<Record<string, any>>} attempts
 * @param {'costUsd' | 'serverToolFeeUsd'} key
 * @returns {number | null}
 */
function sumAttemptMoney(attempts, key) {
  let total = null
  for (const attempt of attempts) {
    const value = attempt[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    total = total === null ? value : total + value
  }
  return total === null ? null : roundMoney(total)
}

/** Server-tool attempts are billed under the request id but are not model turns. */
const SERVER_TOOL_PROVIDERS = new Set(['tako', 'parallel'])
const SERVER_TOOL_MODEL = /^(?:tako:search|parallel:(?:search|extract|image_search|place_search|decisions|research))$/

/**
 * Whether one generation attempt is a server-tool call rather than a model turn.
 * RouterPlus records each Tako/Parallel call as its own attempt under the same
 * request id, with no model tokens. Mixing one into `finalAttempt` would make a
 * successful model answer look like a zero-token `tako:search` attempt.
 *
 * @param {Record<string, any>} attempt
 */
function isServerToolAttempt(attempt) {
  const provider = String(attempt.provider ?? attempt.deployment ?? '').trim().toLowerCase()
  const model = typeof attempt.model === 'string' ? attempt.model.trim() : ''
  return SERVER_TOOL_PROVIDERS.has(provider) || SERVER_TOOL_MODEL.test(model)
}

/**
 * Normalise one generation attempt. Every field is read defensively: a malformed
 * row becomes a row of `null`s and empty defaults, never a thrown error.
 *
 * @param {unknown} row
 * @returns {Record<string, any>}
 */
function normalizeAttempt(row) {
  const value = isPlainObject(row) ? row : {}
  const tokens = isPlainObject(value.tokens) ? value.tokens : {}
  return {
    attempt: toInteger(value.attempt),
    deployment: asText(value.deployment),
    provider: asText(value.provider),
    model: asText(value.model),
    outcome: asText(value.outcome),
    usageProvenance: asText(value.usage_provenance),
    tokens: {
      input: toCount(tokens.input),
      cached: toCount(tokens.cached),
      cacheWrite: toCount(tokens.cache_write),
      output: toCount(tokens.output),
      reasoning: toCount(tokens.reasoning),
    },
    costUsd: toNumber(value.cost_usd),
    reservedMaxUsd: toNumber(value.reserved_max_usd),
    billingSource: asText(value.billing_source),
    inferenceCostUsd: toNumber(value.inference_cost_usd),
    errorCode: asText(value.error_code),
    errorOrigin: asText(value.error_origin),
    serverToolUse: isPlainObject(value.server_tool_use) ? value.server_tool_use : null,
    serverToolFeeUsd: toNumber(value.server_tool_fee_usd),
    droppedParams: Array.isArray(value.dropped_params)
      ? value.dropped_params.filter((entry) => typeof entry === 'string' && entry !== '')
      : [],
    dispatchedAt: asText(value.dispatched_at),
    routeContext: isPlainObject(value.route_context) ? value.route_context : null,
  }
}

/**
 * Parse `GET /v1/generation?id=<requestId>`.
 *
 * The audit lists one row per dispatch. Server-tool calls are excluded from
 * `attemptCount` and from `finalAttempt`; costs still sum over every attempt.
 * `finalAttempt` is the last model attempt whose outcome is `completed`, else the
 * last model attempt, else `null` (for example when the audit only holds tool
 * calls). Costs are summed over every attempt; a missing or non-numeric cost
 * contributes nothing, and `null` means no attempt reported a numeric cost at all.
 *
 * @param {unknown} payload parsed object, JSON string or Buffer
 * @param {number} [maxBytes] byte cap for raw inputs
 * @returns {{
 *   requestId: string | null,
 *   admissionEvents: object[],
 *   attempts: Record<string, any>[],
 *   attemptCount: number,
 *   totalAttemptCount: number,
 *   serverToolAttemptCount: number,
 *   totalCostUsd: number | null,
 *   totalServerToolFeeUsd: number | null,
 *   finalAttempt: Record<string, any> | null,
 * }}
 */
export function parseRouterPlusGeneration(payload, maxBytes = GENERATION_MAX_BYTES) {
  const raw = decodePayload(payload, maxBytes, 'RouterPlus generation')
  if (!isPlainObject(raw) || !Array.isArray(raw.attempts)) {
    throw new Error('RouterPlus generation payload has no attempts array')
  }
  const attempts = raw.attempts.map(normalizeAttempt)
  const modelAttempts = attempts.filter((attempt) => !isServerToolAttempt(attempt))
  const admissionEvents = Array.isArray(raw.admission_events)
    ? raw.admission_events.filter(isPlainObject)
    : []
  let finalAttempt = null
  for (let index = modelAttempts.length - 1; index >= 0; index -= 1) {
    if (modelAttempts[index].outcome === 'completed') {
      finalAttempt = modelAttempts[index]
      break
    }
  }
  if (finalAttempt === null && modelAttempts.length > 0) finalAttempt = modelAttempts[modelAttempts.length - 1]
  return {
    requestId: asText(raw.request_id),
    admissionEvents,
    attempts,
    attemptCount: modelAttempts.length,
    totalAttemptCount: attempts.length,
    serverToolAttemptCount: attempts.length - modelAttempts.length,
    totalCostUsd: sumAttemptMoney(attempts, 'costUsd'),
    totalServerToolFeeUsd: sumAttemptMoney(attempts, 'serverToolFeeUsd'),
    finalAttempt,
  }
}

/**
 * Normalise one row of `recent_attempts` from `GET /v1/usage`.
 *
 * @param {unknown} row
 * @returns {Record<string, any>}
 */
function normalizeRecentAttempt(row) {
  const value = isPlainObject(row) ? row : {}
  return {
    requestId: asText(value.request_id),
    deployment: asText(value.deployment),
    model: asText(value.model),
    outcome: asText(value.outcome),
    inputTokens: toCount(value.input_tokens),
    outputTokens: toCount(value.output_tokens),
    costUsd: toNumber(value.cost_usd),
    billingSource: asText(value.billing_source),
    inferenceCostUsd: toNumber(value.inference_cost_usd),
    inferencePriceSource: asText(value.inference_price_source),
    usageProvenance: asText(value.usage_provenance),
    serverToolUse: isPlainObject(value.server_tool_use) ? value.server_tool_use : null,
    serverToolFeeUsd: toNumber(value.server_tool_fee_usd),
    at: asText(value.at),
  }
}

/**
 * Parse `GET /v1/usage`.
 *
 * The three balance fields are `null` when absent or malformed (RouterPlus returns
 * `null` for a key bound to an explicit workspace or principal). `recent_attempts`
 * may be absent; it then parses to `[]`.
 *
 * @param {unknown} payload parsed object, JSON string or Buffer
 * @param {number} [maxBytes] byte cap for raw inputs
 * @returns {{
 *   balanceUsd: number | null,
 *   creditedUsd: number | null,
 *   spentUsd: number | null,
 *   recentAttempts: Record<string, any>[],
 * }}
 */
export function parseRouterPlusUsage(payload, maxBytes = USAGE_MAX_BYTES) {
  const raw = decodePayload(payload, maxBytes, 'RouterPlus usage')
  if (!isPlainObject(raw)) {
    throw new Error('RouterPlus usage payload is not an object')
  }
  const rows = Array.isArray(raw.recent_attempts) ? raw.recent_attempts : []
  return {
    balanceUsd: toFiniteNumber(raw.balance_usd),
    creditedUsd: toFiniteNumber(raw.credited_usd),
    spentUsd: toFiniteNumber(raw.spent_usd),
    recentAttempts: rows.map(normalizeRecentAttempt),
  }
}

/**
 * Total server-tool calls recorded across the attempts of a generation audit.
 * `null` when no attempt carries a numeric field; `0` when a numeric field is
 * present and all its values are zero.
 *
 * @param {unknown} attempts
 * @returns {number | null}
 */
function sumServerToolCalls(attempts) {
  if (!Array.isArray(attempts)) return null
  let total = 0
  let found = false
  for (const attempt of attempts) {
    if (!isPlainObject(attempt) || !isPlainObject(attempt.serverToolUse)) continue
    for (const value of Object.values(attempt.serverToolUse)) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        total += value
        found = true
      }
    }
  }
  return found ? roundMoney(total) : null
}

/**
 * Backfill a relay record from a parsed generation audit.
 *
 * Only fields the response left missing (`null` or `undefined`) are written; a value
 * the stream already reported is never overwritten, and a zero already on the record
 * stays zero. `attempts` takes the larger of the existing count and the audit's
 * count, so a count from a response header is raised when the audit knows of more
 * dispatches but never reduced. `serverToolCalls` is only written when the audit has
 * at least one numeric server-tool field; an explicit zero is a real answer.
 *
 * @param {Record<string, any>} record
 * @param {ReturnType<typeof parseRouterPlusGeneration>} parsed
 * @returns {boolean} whether any field changed
 */
export function fillFromRouterPlusGeneration(record, parsed) {
  if (!isPlainObject(record) || !isPlainObject(parsed)) return false
  let changed = false

  /** @param {string} key @param {unknown} value */
  const fill = (key, value) => {
    if (value === null || value === undefined) return
    if (record[key] !== null && record[key] !== undefined) return
    record[key] = value
    changed = true
  }

  fill('costUsd', parsed.totalCostUsd)
  const finalAttempt = isPlainObject(parsed.finalAttempt) ? parsed.finalAttempt : null
  const tokens = finalAttempt !== null && isPlainObject(finalAttempt.tokens) ? finalAttempt.tokens : {}
  fill('providerName', finalAttempt?.deployment ?? finalAttempt?.provider)
  fill('servedModel', finalAttempt?.model)
  fill('promptTokens', tokens.input)
  fill('completionTokens', tokens.output)
  fill('cacheReadTokens', tokens.cached)
  fill('cacheWriteTokens', tokens.cacheWrite)
  fill('reasoningTokens', tokens.reasoning)
  fill('billingSource', finalAttempt?.billingSource)
  fill('inferenceCostUsd', finalAttempt?.inferenceCostUsd)
  fill('serverToolCostUsd', parsed.totalServerToolFeeUsd)

  const attemptCount = toInteger(parsed.attemptCount)
  if (attemptCount !== null) {
    const current = record.attempts
    if (current === null || current === undefined) {
      record.attempts = attemptCount
      changed = true
    } else if (typeof current === 'number' && Number.isFinite(current) && attemptCount > current) {
      record.attempts = attemptCount
      changed = true
    }
  }

  if (record.serverToolCalls === null || record.serverToolCalls === undefined) {
    const total = sumServerToolCalls(parsed.attempts)
    if (total !== null) {
      record.serverToolCalls = total
      changed = true
    }
  }

  return changed
}

/**
 * Parse a RouterPlus limits body. No schema is documented, so an object is returned
 * as-is; anything else (invalid JSON, an array, a primitive) becomes `null`.
 *
 * @param {unknown} payload parsed object, JSON string or Buffer
 * @returns {Record<string, any> | null}
 */
export function parseRouterPlusLimits(payload) {
  let value = payload
  if (typeof payload === 'string') {
    try {
      value = JSON.parse(payload)
    } catch {
      return null
    }
  } else if (Buffer.isBuffer(payload)) {
    try {
      value = JSON.parse(payload.toString('utf8'))
    } catch {
      return null
    }
  }
  return isPlainObject(value) ? value : null
}
