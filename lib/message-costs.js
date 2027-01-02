/**
 * Per-message cost ledger, persisted beside the usage rollup.
 *
 * The relay sees the billed amount on an HTTP response. The session log sees the
 * message id later. The Host correlates the two and keeps this small ledger so the
 * cost stays attached to a message after a reload. A bad or oversized file is treated
 * as empty history, never as a boot failure.
 */
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { usageStorePath } from './usage-store.js'

export const MESSAGE_COST_STORE_VERSION = 1
export const MESSAGE_COST_LIMIT = 2000
export const MESSAGE_COST_MAX_BYTES = 512 * 1024

/** @param {NodeJS.ProcessEnv} [env] */
export function messageCostStorePath(env = process.env) {
  return join(dirname(usageStorePath(env)), 'message-costs.json')
}

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : ''
}

/** @param {unknown} value */
function count(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

/** @param {unknown} value */
function money(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e6 ? value : null
}

/**
 * @param {unknown} raw
 * @returns {{ version: 1, messages: Array<{ id: string, session: string, turn: number|null, costUsd: number, at: number, model: string, promptTokens: number, completionTokens: number }> } | null}
 */
export function decodeMessageCostStore(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (value.version !== MESSAGE_COST_STORE_VERSION || !Array.isArray(value.messages)) return null
  const messages = []
  const seen = new Set()
  for (const item of value.messages) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const row = /** @type {Record<string, unknown>} */ (item)
    const id = text(row.id)
    const session = text(row.session)
    const costUsd = money(row.costUsd)
    const at = typeof row.at === 'number' && Number.isFinite(row.at) && row.at >= 0 ? row.at : null
    if (id === '' || session === '' || costUsd === null || at === null || seen.has(id)) continue
    seen.add(id)
    messages.push({
      id,
      session,
      turn: Number.isInteger(row.turn) && row.turn >= 0 ? row.turn : null,
      costUsd,
      at,
      model: typeof row.model === 'string' ? row.model : '',
      promptTokens: count(row.promptTokens),
      completionTokens: count(row.completionTokens),
      cacheReadTokens: count(row.cacheReadTokens),
      cacheWriteTokens: count(row.cacheWriteTokens),
      reasoningTokens: count(row.reasoningTokens),
      providerName: typeof row.providerName === 'string' ? row.providerName : '',
      servedTier: typeof row.servedTier === 'string' ? row.servedTier : '',
      preset: typeof row.preset === 'string' ? row.preset : '',
      genId: typeof row.genId === 'string' ? row.genId : '',
    })
  }
  messages.sort((left, right) => left.at - right.at)
  if (messages.length > MESSAGE_COST_LIMIT) messages.splice(0, messages.length - MESSAGE_COST_LIMIT)
  return { version: MESSAGE_COST_STORE_VERSION, messages }
}

/** @param {string} path */
export function readMessageCostStoreSync(path) {
  try {
    const info = statSync(path)
    if (!info.isFile() || info.size > MESSAGE_COST_MAX_BYTES) return null
    return decodeMessageCostStore(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return null
  }
}

/**
 * @param {string} path
 * @param {{ version: number, messages: unknown[] }} state
 * @returns {Promise<boolean>}
 */
export async function writeMessageCostStore(path, state) {
  let payload
  try {
    payload = JSON.stringify(state)
  } catch {
    return false
  }
  if (Buffer.byteLength(payload, 'utf8') > MESSAGE_COST_MAX_BYTES) return false
  const temp = `${path}.${process.pid}.tmp`
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(temp, payload, { encoding: 'utf8', mode: 0o600 })
    await rename(temp, path)
    return true
  } catch {
    return false
  }
}

/**
 * @param {string} path
 * @param {{ version: number, messages: unknown[] }} state
 * @returns {boolean}
 */
export function writeMessageCostStoreSync(path, state) {
  let payload
  try {
    payload = JSON.stringify(state)
  } catch {
    return false
  }
  if (Buffer.byteLength(payload, 'utf8') > MESSAGE_COST_MAX_BYTES) return false
  const temp = `${path}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(temp, payload, { encoding: 'utf8', mode: 0o600 })
    renameSync(temp, path)
    return true
  } catch {
    return false
  }
}
