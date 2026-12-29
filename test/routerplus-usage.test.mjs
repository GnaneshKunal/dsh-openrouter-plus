/**
 * Unit tests for the RouterPlus usage and generation adapters.
 *
 * The payload shapes follow RouterPlus's public docs: `GET /v1/generation` returns
 * `{ request_id, admission_events, attempts }` and `GET /v1/usage` returns
 * `{ balance_usd, credited_usd, spent_usd, recent_attempts }`. Every fixture is local;
 * nothing here touches the network.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  fillFromRouterPlusGeneration,
  parseRouterPlusGeneration,
  parseRouterPlusLimits,
  parseRouterPlusUsage,
} from '../lib/routerplus-usage.js'

/** A raw generation attempt in the documented wire shape. */
function rawAttempt(overrides = {}) {
  return {
    attempt: 1,
    deployment: 'provider-a',
    provider: 'provider-a-inc',
    model: 'claude-sonnet-4-5',
    outcome: 'failed',
    usage_provenance: 'observed',
    tokens: { input: 1200, cached: 0, cache_write: 0, output: 0, reasoning: 0 },
    reserved_max_usd: 0.009,
    cost_usd: 0.0036,
    billing_source: 'house',
    inference_cost_usd: 0.0036,
    error_code: 'upstream_error',
    error_origin: 'upstream',
    server_tool_use: null,
    server_tool_fee_usd: null,
    dropped_params: [],
    dispatched_at: '2026-09-04T09:12:31.512Z',
    route_context: { plan: 'plan-1' },
    ...overrides,
  }
}

/** The normalised shape every attempt row must have, filled with defaults. */
function emptyAttempt() {
  return {
    attempt: null,
    deployment: null,
    provider: null,
    model: null,
    outcome: null,
    usageProvenance: null,
    tokens: { input: null, cached: null, cacheWrite: null, output: null, reasoning: null },
    costUsd: null,
    reservedMaxUsd: null,
    billingSource: null,
    inferenceCostUsd: null,
    errorCode: null,
    errorOrigin: null,
    serverToolUse: null,
    serverToolFeeUsd: null,
    droppedParams: [],
    dispatchedAt: null,
    routeContext: null,
  }
}

test('parseRouterPlusGeneration parses a failed attempt and a completed attempt', () => {
  const admissionEvents = [{ origin: 'gateway', scope: 'model', status: 429, occurred_at: '2026-09-04T09:12:30.000Z' }]
  const payload = {
    request_id: '0b6f6a4e-6a01-4c5e-9d5a-1c9f2b7e8a33',
    admission_events: admissionEvents,
    attempts: [
      rawAttempt(),
      rawAttempt({
        attempt: 2,
        deployment: 'provider-b',
        provider: 'provider-b-inc',
        outcome: 'completed',
        tokens: { input: 1200, cached: 800, cache_write: 12, output: 350, reasoning: 40 },
        cost_usd: 0.00669,
        inference_cost_usd: 0.00669,
        error_code: '',
        error_origin: null,
        server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 },
        server_tool_fee_usd: 0.014,
        dropped_params: ['temperature'],
        dispatched_at: '2026-09-04T09:12:33.104Z',
        route_context: { plan: 'plan-2' },
      }),
    ],
  }

  const parsed = parseRouterPlusGeneration(payload)
  assert.equal(parsed.requestId, '0b6f6a4e-6a01-4c5e-9d5a-1c9f2b7e8a33')
  assert.deepEqual(parsed.admissionEvents, admissionEvents)
  assert.equal(parsed.attemptCount, 2)
  assert.deepEqual(parsed.attempts[0], {
    attempt: 1,
    deployment: 'provider-a',
    provider: 'provider-a-inc',
    model: 'claude-sonnet-4-5',
    outcome: 'failed',
    usageProvenance: 'observed',
    tokens: { input: 1200, cached: 0, cacheWrite: 0, output: 0, reasoning: 0 },
    costUsd: 0.0036,
    reservedMaxUsd: 0.009,
    billingSource: 'house',
    inferenceCostUsd: 0.0036,
    errorCode: 'upstream_error',
    errorOrigin: 'upstream',
    serverToolUse: null,
    serverToolFeeUsd: null,
    droppedParams: [],
    dispatchedAt: '2026-09-04T09:12:31.512Z',
    routeContext: { plan: 'plan-1' },
  })
  assert.deepEqual(parsed.attempts[1], {
    attempt: 2,
    deployment: 'provider-b',
    provider: 'provider-b-inc',
    model: 'claude-sonnet-4-5',
    outcome: 'completed',
    usageProvenance: 'observed',
    tokens: { input: 1200, cached: 800, cacheWrite: 12, output: 350, reasoning: 40 },
    costUsd: 0.00669,
    reservedMaxUsd: 0.009,
    billingSource: 'house',
    inferenceCostUsd: 0.00669,
    errorCode: null,
    errorOrigin: null,
    serverToolUse: { web_search_requests: 2, web_fetch_requests: 1 },
    serverToolFeeUsd: 0.014,
    droppedParams: ['temperature'],
    dispatchedAt: '2026-09-04T09:12:33.104Z',
    routeContext: { plan: 'plan-2' },
  })
  assert.equal(parsed.totalCostUsd, 0.01029)
  assert.equal(parsed.totalServerToolFeeUsd, 0.014)
  assert.deepEqual(parsed.finalAttempt, parsed.attempts[1])
})

test('parseRouterPlusGeneration accepts JSON strings and Buffers', () => {
  const payload = { request_id: 'req-1', attempts: [rawAttempt()] }
  const raw = JSON.stringify(payload)
  const fromString = parseRouterPlusGeneration(raw)
  const fromBuffer = parseRouterPlusGeneration(Buffer.from(raw, 'utf8'))
  assert.deepEqual(fromString, parseRouterPlusGeneration(payload))
  assert.deepEqual(fromBuffer, fromString)
})

test('finalAttempt is the last completed attempt, else the last attempt, else null', () => {
  const completedThenFailed = parseRouterPlusGeneration({
    attempts: [
      rawAttempt({ attempt: 1, outcome: 'completed' }),
      rawAttempt({ attempt: 2, outcome: 'failed' }),
    ],
  })
  assert.equal(completedThenFailed.finalAttempt.attempt, 1)

  const twoCompleted = parseRouterPlusGeneration({
    attempts: [
      rawAttempt({ attempt: 1, outcome: 'failed' }),
      rawAttempt({ attempt: 2, outcome: 'completed' }),
      rawAttempt({ attempt: 3, outcome: 'failed' }),
      rawAttempt({ attempt: 4, outcome: 'completed' }),
    ],
  })
  assert.equal(twoCompleted.finalAttempt.attempt, 4)

  const noCompleted = parseRouterPlusGeneration({
    attempts: [
      rawAttempt({ attempt: 1, outcome: 'failed' }),
      rawAttempt({ attempt: 2, outcome: 'cancelled' }),
    ],
  })
  assert.equal(noCompleted.finalAttempt.attempt, 2)

  const empty = parseRouterPlusGeneration({ attempts: [] })
  assert.equal(empty.finalAttempt, null)
  assert.equal(empty.attemptCount, 0)
  assert.equal(empty.requestId, null)
  assert.deepEqual(empty.admissionEvents, [])
  assert.equal(empty.totalCostUsd, null)
  assert.equal(empty.totalServerToolFeeUsd, null)
  assert.deepEqual(empty.attempts, [])
})

test('cost totals keep zero distinct from null and round floating-point noise', () => {
  const zeroCosts = parseRouterPlusGeneration({
    attempts: [
      rawAttempt({ cost_usd: 0, server_tool_fee_usd: 0 }),
      rawAttempt({ cost_usd: 0, server_tool_fee_usd: 0 }),
    ],
  })
  assert.equal(zeroCosts.totalCostUsd, 0)
  assert.equal(zeroCosts.totalServerToolFeeUsd, 0)

  const noNumericCost = parseRouterPlusGeneration({
    attempts: [
      rawAttempt({ cost_usd: null, server_tool_fee_usd: null }),
      rawAttempt({ cost_usd: '0.5', server_tool_fee_usd: '0.1' }),
      rawAttempt({ cost_usd: -1, server_tool_fee_usd: -1 }),
    ],
  })
  assert.equal(noNumericCost.totalCostUsd, null)
  assert.equal(noNumericCost.totalServerToolFeeUsd, null)

  const mixed = parseRouterPlusGeneration({
    attempts: [
      rawAttempt({ cost_usd: 0, server_tool_fee_usd: null }),
      rawAttempt({ cost_usd: null, server_tool_fee_usd: 0 }),
      rawAttempt({ cost_usd: 0.25, server_tool_fee_usd: 0.014 }),
    ],
  })
  assert.equal(mixed.totalCostUsd, 0.25)
  assert.equal(mixed.totalServerToolFeeUsd, 0.014)

  const floating = parseRouterPlusGeneration({
    attempts: [
      rawAttempt({ cost_usd: 0.1, server_tool_fee_usd: 0.007 }),
      rawAttempt({ cost_usd: 0.2, server_tool_fee_usd: 0.014 }),
    ],
  })
  assert.equal(floating.totalCostUsd, 0.3)
  assert.equal(floating.totalServerToolFeeUsd, 0.021)
})

test('malformed generation rows and fields become null or defaults without throwing', () => {
  const parsed = parseRouterPlusGeneration({
    request_id: 42,
    admission_events: 'not-an-array',
    attempts: [
      null,
      'not an object',
      42,
      {
        attempt: '1',
        deployment: '',
        provider: '  ',
        model: 9,
        outcome: null,
        usage_provenance: 5,
        tokens: 'bad',
        cost_usd: -1,
        reserved_max_usd: 'x',
        billing_source: [],
        inference_cost_usd: NaN,
        error_code: '   ',
        error_origin: {},
        server_tool_use: [],
        server_tool_fee_usd: Infinity,
        dropped_params: ['temperature', 2, '', null],
        dispatched_at: 99,
        route_context: [1, 2],
      },
      {
        attempt: 2.5,
        tokens: { input: 10, cached: '5', cache_write: -1, output: 2.6, reasoning: 0 },
        dropped_params: 'temperature',
        server_tool_use: { web_search_requests: 0 },
      },
    ],
  })
  assert.equal(parsed.requestId, null)
  assert.deepEqual(parsed.admissionEvents, [])
  assert.equal(parsed.attemptCount, 5)
  assert.deepEqual(parsed.attempts[0], emptyAttempt())
  assert.deepEqual(parsed.attempts[1], emptyAttempt())
  assert.deepEqual(parsed.attempts[2], emptyAttempt())
  assert.deepEqual(parsed.attempts[3], { ...emptyAttempt(), droppedParams: ['temperature'] })
  assert.deepEqual(parsed.attempts[4], {
    ...emptyAttempt(),
    tokens: { input: 10, cached: null, cacheWrite: null, output: 3, reasoning: 0 },
    serverToolUse: { web_search_requests: 0 },
  })
  assert.equal(parsed.totalCostUsd, null)
  assert.equal(parsed.totalServerToolFeeUsd, null)
  assert.equal(parsed.finalAttempt, parsed.attempts[4])
})

test('generation admission events keep raw objects and ignore non-object entries', () => {
  const first = { origin: 'gateway', scope: 'model', status: 429 }
  const second = { origin: 'gateway', scope: 'balance', limit_kind: 'spend', reason: 'pass_used_up' }
  const parsed = parseRouterPlusGeneration({ admission_events: [first, null, 'x', second], attempts: [] })
  assert.deepEqual(parsed.admissionEvents, [first, second])
  assert.equal(parsed.admissionEvents[0], first, 'events are kept raw, not copied field by field')
})

test('parseRouterPlusGeneration rejects bodies without an attempts array', () => {
  for (const payload of [
    {},
    { request_id: 'r' },
    { attempts: null },
    { attempts: {} },
    { attempts: 'nope' },
    null,
    undefined,
    [],
    '[]',
    '{"request_id":"r"}',
    42,
    true,
  ]) {
    assert.throws(() => parseRouterPlusGeneration(payload), /attempts/, `payload: ${String(payload)}`)
  }
  assert.throws(() => parseRouterPlusGeneration('{not json'), SyntaxError)
})

test('parseRouterPlusGeneration enforces the byte cap before parsing raw input', () => {
  const raw = JSON.stringify({ request_id: 'req-cap', attempts: [] })
  const bytes = Buffer.byteLength(raw, 'utf8')
  assert.equal(parseRouterPlusGeneration(raw, bytes).requestId, 'req-cap')
  assert.throws(() => parseRouterPlusGeneration(raw, bytes - 1), /exceeds/)
  assert.equal(parseRouterPlusGeneration(Buffer.from(raw), bytes).requestId, 'req-cap')
  assert.throws(() => parseRouterPlusGeneration(Buffer.from(raw), bytes - 1), /exceeds/)

  const unicode = JSON.stringify({ request_id: 'é'.repeat(10), attempts: [] })
  assert.ok(Buffer.byteLength(unicode, 'utf8') > unicode.length, 'multi-byte text makes bytes exceed characters')
  assert.equal(parseRouterPlusGeneration(unicode, Buffer.byteLength(unicode, 'utf8')).requestId, 'é'.repeat(10))
  assert.throws(() => parseRouterPlusGeneration(unicode, unicode.length + 1), /exceeds/)

  const defaultCap = 4 * 1024 * 1024
  assert.throws(() => parseRouterPlusGeneration('x'.repeat(defaultCap + 1)), /exceeds/)
})

test('parseRouterPlusUsage parses balances and recent attempts', () => {
  const payload = {
    balance_usd: 0.98971,
    credited_usd: 1.0,
    spent_usd: 0.01029,
    recent_attempts: [
      {
        request_id: '0b6f6a4e-6a01-4c5e-9d5a-1c9f2b7e8a33',
        deployment: 'provider-b',
        model: 'claude-sonnet-4-5',
        outcome: 'completed',
        usage_provenance: 'observed',
        input_tokens: 1200,
        output_tokens: 350,
        cost_usd: 0.00669,
        billing_source: 'house',
        inference_cost_usd: 0.00669,
        server_tool_fee_usd: 0.014,
        at: '2026-09-04T09:12:33.104Z',
      },
      {
        request_id: '0b6f6a4e-6a01-4c5e-9d5a-1c9f2b7e8a33',
        deployment: 'provider-a',
        model: 'claude-sonnet-4-5',
        outcome: 'failed',
        input_tokens: 1200,
        output_tokens: 0,
        cost_usd: 0.0036,
        billing_source: 'house',
        inference_cost_usd: 0.0036,
        at: '2026-09-04T09:12:31.512Z',
      },
    ],
  }
  const parsed = parseRouterPlusUsage(payload)
  assert.deepEqual(parsed, {
    balanceUsd: 0.98971,
    creditedUsd: 1,
    spentUsd: 0.01029,
    recentAttempts: [
      {
        requestId: '0b6f6a4e-6a01-4c5e-9d5a-1c9f2b7e8a33',
        deployment: 'provider-b',
        model: 'claude-sonnet-4-5',
        outcome: 'completed',
        inputTokens: 1200,
        outputTokens: 350,
        costUsd: 0.00669,
        billingSource: 'house',
        inferenceCostUsd: 0.00669,
        inferencePriceSource: null,
        usageProvenance: 'observed',
        serverToolUse: null,
        serverToolFeeUsd: 0.014,
        at: '2026-09-04T09:12:33.104Z',
      },
      {
        requestId: '0b6f6a4e-6a01-4c5e-9d5a-1c9f2b7e8a33',
        deployment: 'provider-a',
        model: 'claude-sonnet-4-5',
        outcome: 'failed',
        inputTokens: 1200,
        outputTokens: 0,
        costUsd: 0.0036,
        billingSource: 'house',
        inferenceCostUsd: 0.0036,
        inferencePriceSource: null,
        usageProvenance: null,
        serverToolUse: null,
        serverToolFeeUsd: null,
        at: '2026-09-04T09:12:31.512Z',
      },
    ],
  })

  const raw = JSON.stringify(payload)
  assert.deepEqual(parseRouterPlusUsage(raw), parsed)
  assert.deepEqual(parseRouterPlusUsage(Buffer.from(raw, 'utf8')), parsed)
})

test('parseRouterPlusUsage keeps missing or null balances null and missing attempts empty', () => {
  const missing = parseRouterPlusUsage({})
  assert.deepEqual(missing, { balanceUsd: null, creditedUsd: null, spentUsd: null, recentAttempts: [] })

  const nulls = parseRouterPlusUsage({ balance_usd: null, credited_usd: null, spent_usd: null })
  assert.deepEqual(nulls, { balanceUsd: null, creditedUsd: null, spentUsd: null, recentAttempts: [] })

  const zeros = parseRouterPlusUsage({ balance_usd: 0, credited_usd: 0, spent_usd: 0 })
  assert.deepEqual(zeros, { balanceUsd: 0, creditedUsd: 0, spentUsd: 0, recentAttempts: [] })

  const malformed = parseRouterPlusUsage({
    balance_usd: '1.5',
    credited_usd: 'x',
    spent_usd: Infinity,
    recent_attempts: 'nope',
  })
  assert.deepEqual(malformed, { balanceUsd: null, creditedUsd: null, spentUsd: null, recentAttempts: [] })

  const badRows = parseRouterPlusUsage({
    recent_attempts: [null, { request_id: 7, input_tokens: '5', cost_usd: -1, at: 12 }],
  })
  assert.equal(badRows.recentAttempts.length, 2)
  assert.deepEqual(badRows.recentAttempts[0], {
    requestId: null,
    deployment: null,
    model: null,
    outcome: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    billingSource: null,
    inferenceCostUsd: null,
    inferencePriceSource: null,
    usageProvenance: null,
    serverToolUse: null,
    serverToolFeeUsd: null,
    at: null,
  })
  assert.deepEqual(badRows.recentAttempts[1], badRows.recentAttempts[0])
})

test('parseRouterPlusUsage rejects non-objects and enforces its byte cap', () => {
  for (const payload of [null, undefined, [], 42, true, 'null', '[]', '"text"', '{"a":']) {
    assert.throws(() => parseRouterPlusUsage(payload), `payload: ${String(payload)}`)
  }
  const raw = JSON.stringify({ balance_usd: 1, recent_attempts: [] })
  const bytes = Buffer.byteLength(raw, 'utf8')
  assert.equal(parseRouterPlusUsage(raw, bytes).balanceUsd, 1)
  assert.throws(() => parseRouterPlusUsage(raw, bytes - 1), /exceeds/)
  assert.equal(parseRouterPlusUsage(Buffer.from(raw), bytes).balanceUsd, 1)
  assert.throws(() => parseRouterPlusUsage(Buffer.from(raw), bytes - 1), /exceeds/)
  const defaultCap = 2 * 1024 * 1024
  assert.throws(() => parseRouterPlusUsage('x'.repeat(defaultCap + 1)), /exceeds/)
})

/** A parsed audit with two attempts, the second completed and carrying server tools. */
function sampleAudit(overrides = {}) {
  return parseRouterPlusGeneration({
    request_id: 'req-fill',
    attempts: [
      rawAttempt({ attempt: 1, outcome: 'failed', cost_usd: 0.0036 }),
      rawAttempt({
        attempt: 2,
        deployment: 'provider-b',
        provider: 'provider-b-inc',
        outcome: 'completed',
        tokens: { input: 1200, cached: 800, cache_write: 12, output: 350, reasoning: 40 },
        cost_usd: 0.00669,
        inference_cost_usd: 0.00669,
        server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 },
        server_tool_fee_usd: 0.014,
        ...overrides,
      }),
    ],
  })
}

/** A record whose usage fields are all still missing. */
function emptyRecord() {
  return {
    costUsd: null,
    providerName: null,
    servedModel: null,
    promptTokens: null,
    completionTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
    billingSource: null,
    inferenceCostUsd: null,
    serverToolCostUsd: null,
    attempts: null,
    serverToolCalls: null,
  }
}

test('fillFromRouterPlusGeneration fills every missing field from the audit', () => {
  const parsed = sampleAudit()
  const record = emptyRecord()
  assert.equal(fillFromRouterPlusGeneration(record, parsed), true)
  assert.deepEqual(record, {
    costUsd: 0.01029,
    providerName: 'provider-b',
    servedModel: 'claude-sonnet-4-5',
    promptTokens: 1200,
    completionTokens: 350,
    cacheReadTokens: 800,
    cacheWriteTokens: 12,
    reasoningTokens: 40,
    billingSource: 'house',
    inferenceCostUsd: 0.00669,
    serverToolCostUsd: 0.014,
    attempts: 2,
    serverToolCalls: 3,
  })
})

test('fillFromRouterPlusGeneration falls back from deployment to provider', () => {
  const fallback = parseRouterPlusGeneration({
    attempts: [rawAttempt({ deployment: null, provider: 'provider-inc', outcome: 'completed' })],
  })
  const record = { providerName: null }
  assert.equal(fillFromRouterPlusGeneration(record, fallback), true)
  assert.equal(record.providerName, 'provider-inc')

  const neither = parseRouterPlusGeneration({
    attempts: [rawAttempt({ deployment: null, provider: null, outcome: 'completed' })],
  })
  const neitherRecord = fullRecord({ providerName: null, attempts: 1 })
  assert.equal(fillFromRouterPlusGeneration(neitherRecord, neither), false)
  assert.equal(neitherRecord.providerName, null)
})

test('fillFromRouterPlusGeneration preserves zeros and never overwrites non-null values', () => {
  const parsed = sampleAudit()
  const record = {
    costUsd: 0,
    providerName: 'existing-provider',
    servedModel: 'existing-model',
    promptTokens: 0,
    completionTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    billingSource: 'byok',
    inferenceCostUsd: 0,
    serverToolCostUsd: 0,
    attempts: 2,
    serverToolCalls: 0,
  }
  assert.equal(fillFromRouterPlusGeneration(record, parsed), false)
  assert.deepEqual(record, {
    costUsd: 0,
    providerName: 'existing-provider',
    servedModel: 'existing-model',
    promptTokens: 0,
    completionTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    billingSource: 'byok',
    inferenceCostUsd: 0,
    serverToolCostUsd: 0,
    attempts: 2,
    serverToolCalls: 0,
  })
})

test('fillFromRouterPlusGeneration fills only the fields that are missing', () => {
  const parsed = sampleAudit()
  const record = emptyRecord()
  record.costUsd = 0.5
  record.providerName = 'from-stream'
  record.attempts = 5
  record.serverToolCalls = 9
  assert.equal(fillFromRouterPlusGeneration(record, parsed), true)
  assert.equal(record.costUsd, 0.5)
  assert.equal(record.providerName, 'from-stream')
  assert.equal(record.attempts, 5)
  assert.equal(record.serverToolCalls, 9)
  assert.equal(record.servedModel, 'claude-sonnet-4-5')
  assert.equal(record.promptTokens, 1200)
  assert.equal(record.completionTokens, 350)
  assert.equal(record.cacheReadTokens, 800)
  assert.equal(record.cacheWriteTokens, 12)
  assert.equal(record.reasoningTokens, 40)
  assert.equal(record.billingSource, 'house')
  assert.equal(record.inferenceCostUsd, 0.00669)
  assert.equal(record.serverToolCostUsd, 0.014)
})

test('attempts take the larger count and never shrink an existing higher count', () => {
  const parsed = sampleAudit()
  const lower = { ...emptyRecord(), attempts: 1 }
  assert.equal(fillFromRouterPlusGeneration(lower, parsed), true)
  assert.equal(lower.attempts, 2)

  const zero = { ...emptyRecord(), attempts: 0 }
  assert.equal(fillFromRouterPlusGeneration(zero, parsed), true)
  assert.equal(zero.attempts, 2)

  const higher = { ...emptyRecord(), attempts: 5 }
  assert.equal(fillFromRouterPlusGeneration(higher, parsed), true)
  assert.equal(higher.attempts, 5)
  assert.equal(higher.costUsd, 0.01029)

  const alreadyHigher = { ...emptyRecord(), attempts: 5 }
  fillFromRouterPlusGeneration(alreadyHigher, parsed)
  assert.equal(fillFromRouterPlusGeneration(alreadyHigher, parsed), false)
  assert.equal(alreadyHigher.attempts, 5)
})

test('serverToolCalls sums numeric fields and treats an explicit zero as a value', () => {
  const zeroTools = parseRouterPlusGeneration({
    attempts: [rawAttempt({ server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 } })],
  })
  const record = { serverToolCalls: null }
  assert.equal(fillFromRouterPlusGeneration(record, zeroTools), true)
  assert.equal(record.serverToolCalls, 0)

  const manyTools = parseRouterPlusGeneration({
    attempts: [
      rawAttempt({ server_tool_use: { web_search_requests: 1 } }),
      rawAttempt({ server_tool_use: { web_search_requests: 3, web_fetch_requests: 2 } }),
    ],
  })
  const summed = { serverToolCalls: null }
  assert.equal(fillFromRouterPlusGeneration(summed, manyTools), true)
  assert.equal(summed.serverToolCalls, 6)

  const noNumeric = parseRouterPlusGeneration({
    attempts: [
      rawAttempt({ server_tool_use: null }),
      rawAttempt({ server_tool_use: { note: 'x', web_search_requests: '2' } }),
    ],
  })
  const untouched = fullRecord({ costUsd: 0.0072, serverToolCalls: null })
  assert.equal(fillFromRouterPlusGeneration(untouched, noNumeric), false)
  assert.equal(untouched.serverToolCalls, null)

  const existingZero = fullRecord({ costUsd: 0.0072, serverToolCalls: 0 })
  assert.equal(fillFromRouterPlusGeneration(existingZero, manyTools), false)
  assert.equal(existingZero.serverToolCalls, 0)
})

test('costUsd is never set from null to zero unless the audit total is actually zero', () => {
  const unsettled = parseRouterPlusGeneration({
    attempts: [rawAttempt({ cost_usd: null, server_tool_fee_usd: null })],
  })
  const pending = emptyRecord()
  assert.equal(fillFromRouterPlusGeneration(pending, unsettled), true, 'attempts and tokens still fill')
  assert.equal(pending.costUsd, null)

  const free = parseRouterPlusGeneration({ attempts: [rawAttempt({ cost_usd: 0 })] })
  const record = emptyRecord()
  assert.equal(fillFromRouterPlusGeneration(record, free), true)
  assert.equal(record.costUsd, 0)
})

test('an audit with no attempts fills only attempts and a second call changes nothing', () => {
  const empty = parseRouterPlusGeneration({ attempts: [] })
  const record = emptyRecord()
  assert.equal(fillFromRouterPlusGeneration(record, empty), true)
  assert.deepEqual(record, { ...emptyRecord(), attempts: 0 })
  assert.equal(fillFromRouterPlusGeneration(record, empty), false)
})

/** A record whose usage fields are all populated from {@link sampleAudit}. */
function fullRecord(overrides = {}) {
  return {
    costUsd: 0.01029,
    providerName: 'provider-b',
    servedModel: 'claude-sonnet-4-5',
    promptTokens: 1200,
    completionTokens: 350,
    cacheReadTokens: 800,
    cacheWriteTokens: 12,
    reasoningTokens: 40,
    billingSource: 'house',
    inferenceCostUsd: 0.00669,
    serverToolCostUsd: 0.014,
    attempts: 2,
    serverToolCalls: 3,
    ...overrides,
  }
}

test('parseRouterPlusLimits returns an object as-is and null for anything else', () => {
  const limits = { requests_per_minute: 60, nested: { max_tokens: 4096 }, list: [1, 2] }
  assert.equal(parseRouterPlusLimits(limits), limits)
  assert.deepEqual(parseRouterPlusLimits(JSON.stringify(limits)), limits)
  assert.deepEqual(parseRouterPlusLimits(Buffer.from(JSON.stringify(limits), 'utf8')), limits)

  assert.equal(parseRouterPlusLimits('{not json'), null)
  assert.equal(parseRouterPlusLimits(Buffer.from('{not json')), null)
  assert.equal(parseRouterPlusLimits(null), null)
  assert.equal(parseRouterPlusLimits(undefined), null)
  assert.equal(parseRouterPlusLimits(42), null)
  assert.equal(parseRouterPlusLimits(true), null)
  assert.equal(parseRouterPlusLimits('null'), null)
  assert.equal(parseRouterPlusLimits('[]'), null)
  assert.equal(parseRouterPlusLimits('"text"'), null)
  assert.equal(parseRouterPlusLimits([1, 2]), null)
})

test('server-tool attempts do not replace the model attempt in the audit', () => {
  const payload = {
    request_id: 'req-tools',
    attempts: [
      rawAttempt({
        attempt: 1,
        deployment: 'anthropic',
        provider: 'anthropic',
        model: 'claude-haiku-4-5',
        outcome: 'completed',
        tokens: { input: 120, cached: 0, cache_write: 0, output: 30, reasoning: 0 },
        cost_usd: 0.0003,
        inference_cost_usd: 0.0003,
      }),
      rawAttempt({
        attempt: 2,
        deployment: 'tako',
        provider: 'tako',
        model: 'tako:search',
        outcome: 'completed',
        tokens: { input: 0, cached: 0, cache_write: 0, output: 0, reasoning: 0 },
        cost_usd: 0.007,
        server_tool_use: { web_search_requests: 1 },
        server_tool_fee_usd: 0.007,
      }),
      rawAttempt({
        attempt: 3,
        deployment: 'parallel',
        provider: 'parallel',
        model: 'parallel:search',
        outcome: 'completed',
        tokens: { input: 0, cached: 0, cache_write: 0, output: 0, reasoning: 0 },
        cost_usd: 0.001,
        server_tool_use: { web_search_requests: 1 },
        server_tool_fee_usd: 0.001,
      }),
    ],
  }
  const parsed = parseRouterPlusGeneration(payload)
  assert.equal(parsed.attemptCount, 1, 'only model attempts count as dispatches')
  assert.equal(parsed.totalAttemptCount, 3)
  assert.equal(parsed.serverToolAttemptCount, 2)
  assert.equal(parsed.finalAttempt.model, 'claude-haiku-4-5')
  assert.equal(parsed.finalAttempt.deployment, 'anthropic')
  assert.equal(parsed.totalCostUsd, 0.0083)
  assert.equal(parsed.totalServerToolFeeUsd, 0.008)

  const record = { providerName: null, servedModel: null, promptTokens: null, completionTokens: null, attempts: null, serverToolCalls: null, costUsd: null, serverToolCostUsd: null, billingSource: null, inferenceCostUsd: null }
  fillFromRouterPlusGeneration(record, parsed)
  assert.equal(record.providerName, 'anthropic')
  assert.equal(record.servedModel, 'claude-haiku-4-5')
  assert.equal(record.promptTokens, 120)
  assert.equal(record.completionTokens, 30)
  assert.equal(record.attempts, 1)
  assert.equal(record.costUsd, 0.0083)
  assert.equal(record.serverToolCostUsd, 0.008)
  assert.equal(record.serverToolCalls, 2)

  const toolsOnly = parseRouterPlusGeneration({ attempts: payload.attempts.slice(1) })
  assert.equal(toolsOnly.attemptCount, 0)
  assert.equal(toolsOnly.finalAttempt, null)
  const toolRecord = { providerName: null, servedModel: null, promptTokens: null, completionTokens: null, attempts: null, serverToolCalls: null, costUsd: null, serverToolCostUsd: null }
  fillFromRouterPlusGeneration(toolRecord, toolsOnly)
  assert.equal(toolRecord.providerName, null)
  assert.equal(toolRecord.servedModel, null)
  assert.equal(toolRecord.promptTokens, null)
  assert.equal(toolRecord.attempts, 0)
  assert.equal(toolRecord.costUsd, 0.008)
  assert.equal(toolRecord.serverToolCostUsd, 0.008)
})
