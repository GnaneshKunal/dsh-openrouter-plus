/**
 * Unit tests for the persisted per-message cost ledger. It is advisory like the usage
 * store: malformed rows are dropped and a bad file reads as empty history.
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import {
  MESSAGE_COST_LIMIT,
  MESSAGE_COST_MAX_BYTES,
  MESSAGE_COST_STORE_VERSION,
  decodeMessageCostStore,
  messageCostStorePath,
  readMessageCostStoreSync,
  writeMessageCostStore,
  writeMessageCostStoreSync,
} from '../lib/message-costs.js'

/** @type {string[]} */
const tempDirs = []
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'oorp-message-costs-'))
  tempDirs.push(dir)
  return dir
}

test('decodeMessageCostStore accepts valid rows and drops malformed ones', () => {
  const decoded = decodeMessageCostStore({
    version: MESSAGE_COST_STORE_VERSION,
    messages: [
      { id: 'm1', session: 's1', turn: 2, costUsd: 0.0012, at: 100, model: 'a/b', promptTokens: 10, completionTokens: 2 },
      { id: '', session: 's1', costUsd: 0.1, at: 101 },
      { id: 'm2', session: 's1', costUsd: -1, at: 102 },
      { id: 'm3', session: 's1', costUsd: 0, at: 103, turn: null },
      { id: 'm4', session: 's1', costUsd: 0.2, at: 104, turn: -1 },
      { id: 'm1', session: 's2', costUsd: 0.3, at: 105 },
      null,
    ],
  })
  assert.equal(decoded.messages.length, 3, 'bad rows and duplicate message ids are dropped')
  assert.deepEqual(decoded.messages.map((row) => row.id), ['m1', 'm3', 'm4'])
  assert.equal(decoded.messages[1].turn, null, 'a missing turn stays null')
  assert.equal(decoded.messages[1].costUsd, 0, 'a real zero cost survives')
  assert.equal(decoded.messages[2].turn, null, 'a negative turn is not a turn')
  assert.equal(decodeMessageCostStore(null), null)
  assert.equal(decodeMessageCostStore({ version: 99, messages: [] }), null)
  assert.equal(decodeMessageCostStore({ version: MESSAGE_COST_STORE_VERSION }), null)
})

test('decodeMessageCostStore keeps at most the newest MESSAGE_COST_LIMIT rows', () => {
  const messages = Array.from({ length: MESSAGE_COST_LIMIT + 5 }, (_, index) => ({
    id: 'm' + index, session: 's', turn: 1, costUsd: 0.001, at: index + 1,
  }))
  const decoded = decodeMessageCostStore({ version: MESSAGE_COST_STORE_VERSION, messages })
  assert.equal(decoded.messages.length, MESSAGE_COST_LIMIT)
  assert.equal(decoded.messages[0].id, 'm5', 'the oldest five fell off')
  assert.equal(decoded.messages.at(-1).id, 'm' + (MESSAGE_COST_LIMIT + 4))
})

test('the message ledger round-trips through the atomic file store', async () => {
  const dir = tempDir()
  const path = join(dir, 'message-costs.json')
  assert.equal(readMessageCostStoreSync(path), null, 'a missing file is empty history')
  const state = {
    version: MESSAGE_COST_STORE_VERSION,
    messages: [
      {
        id: 'm1', session: 's1', turn: 1, costUsd: 0.0004, at: 10, model: 'a/b', promptTokens: 12, completionTokens: 3,
        cacheReadTokens: 4, cacheWriteTokens: 0, reasoningTokens: 2, providerName: 'DeepInfra', servedTier: 'flex',
        preset: 'cheapest', genId: 'gen-1',
      },
    ],
  }
  assert.equal(await writeMessageCostStore(path, state), true)
  assert.deepEqual(readMessageCostStoreSync(path), state)
  assert.equal(writeMessageCostStoreSync(path, { ...state, messages: [...state.messages, { id: 'm2', session: 's1', turn: 2, costUsd: 0, at: 20 }] }), true)
  const read = readMessageCostStoreSync(path)
  assert.deepEqual(read.messages.map((row) => row.id), ['m1', 'm2'])
})

test('a corrupt, oversized or unwritable ledger is refused without throwing', async () => {
  const dir = tempDir()
  const path = join(dir, 'message-costs.json')
  writeFileSync(path, 'not json')
  assert.equal(readMessageCostStoreSync(path), null)
  writeFileSync(path, 'x'.repeat(MESSAGE_COST_MAX_BYTES + 1))
  assert.equal(readMessageCostStoreSync(path), null)
  assert.equal(await writeMessageCostStore(path, { version: 1, messages: [{ id: 'x'.repeat(MESSAGE_COST_MAX_BYTES + 1) }] }), false)
  assert.equal(writeMessageCostStoreSync(join(dir, 'file-as-dir', 'x'), { version: 1, messages: [] }), true, 'missing parents are created')
  const blocker = join(dir, 'blocker')
  writeFileSync(blocker, 'not a directory')
  assert.equal(await writeMessageCostStore(join(blocker, 'message-costs.json'), { version: 1, messages: [] }), false)
})

test('messageCostStorePath sits beside the usage snapshot', () => {
  assert.equal(
    messageCostStorePath({ DSH_HOME: '/tmp/example-home' }),
    join('/tmp/example-home', 'storages', 'dsh-openrouter-plus', 'message-costs.json'),
  )
})
