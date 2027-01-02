/**
 * Integration test for the Host entry: it boots the real `apply()` against a
 * minimal stand-in for a cordis context and talks to the resulting listener over
 * HTTP, exactly as the Models card does.
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

import {
  apply,
  normalizeConfig,
  normalizeProviderFacts,
  normalizeRoutes,
  PROVIDER_SORTS,
  normalizeSessionPrecisions,
  normalizeUsageWidget,
  normalizeUserTracking,
  normalizeUserId,
  generateUserId,
  USER_ID_MAX,
} from '../index.js'

/* Every boot in this file writes the usage snapshot under `$DSH_HOME`. Point that at a
   throwaway directory so a test run can neither read nor overwrite the real one. */
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-openrouter-plus-test-'))

/** The version the package declares, so `/health` is compared against the truth and not a literal. */
const { version: PACKAGE_VERSION } = JSON.parse(
  await readFile(new URL('../package.json', import.meta.url), 'utf8'),
)

/** Reserve a port by binding it, then hand it over. */
async function freePort() {
  const server = http.createServer(() => {})
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
  await new Promise((resolve) => server.close(() => resolve(undefined)))
  return port
}

/**
 * The smallest cordis-shaped context `apply()` needs.
 *
 * @param {{ configEditor?: any, commands?: any }} [options] the services the test
 *   hands the plugin: an editor stub when it drives the endpoints that read and
 *   write config, and a command registry stub when it drives the terminal outlet
 *   (the relay itself touches neither, which is why both are optional)
 */
function createFakeContext(options = {}) {
  /** @type {Array<() => unknown>} */
  const disposers = []
  /** @type {string[]} */
  const logs = []
  /** @type {Map<string, Function[]>} */
  const listeners = new Map()
  const sink = (level) => (...args) => logs.push(`${level}: ${args.map(String).join(' ')}`)
  return {
    ctx: {
      logger: { info: sink('info'), warn: sink('warn'), error: sink('error') },
      /* A service the test did not hand over is absent, not stubbed: the plugin's
         own soft probes are what this fixture is meant to exercise. */
      get: (name) => {
        if (name === 'configEditor') return options.configEditor
        if (name === 'commands') return options.commands
        return undefined
      },
      on(event, handler) {
        if (typeof handler !== 'function') return () => {}
        const list = listeners.get(event) ?? []
        list.push(handler)
        listeners.set(event, list)
        return () => {
          const current = listeners.get(event)
          if (current === undefined) return
          const index = current.indexOf(handler)
          if (index >= 0) current.splice(index, 1)
        }
      },
      effect(fn) {
        const disposer = fn()
        if (typeof disposer === 'function') disposers.push(disposer)
        return () => {}
      },
    },
    logs,
    listeners,
    async dispose() {
      for (const dispose of disposers.reverse()) await dispose()
    },
  }
}

/**
 * A `ctx.configEditor` stub over plain rows: `edit` applies the planner to the
 * entry's config in place, exactly the contract `config-bridge` relies on.
 * @param {Array<any>} rows
 */
function createFakeEditor(rows) {
  const writes = []
  return {
    rows,
    writes,
    configuration: () => rows,
    async edit(entry, change) {
      const before = entry?.options?.config ?? {}
      const next = change(before, entry?.inherited ?? {})
      writes.push({ entry, before, next })
      if (entry?.options) entry.options.config = next
      return next
    },
  }
}

/**
 * A `ctx.commands` stub that records what the terminal outlet registers.
 *
 * The real registry takes a definition and hands back a disposer; that is the whole
 * contract `installTui` relies on, so the stub keeps exactly that shape plus the list a
 * test reads. What the command *says* is proven elsewhere; what this fixture has to
 * prove is that the right definitions arrive and that their handler addresses the relay
 * this boot is listening on.
 */
function createRecordingRegistry() {
  /** @type {Array<any>} */
  const definitions = []
  return {
    definitions,
    register(definition) {
      definitions.push(definition)
      // Handing back a disposer is part of the contract, so the stub returns one;
      // removing the entry it added keeps a teardown from leaving it behind.
      return () => {
        const index = definitions.indexOf(definition)
        if (index >= 0) definitions.splice(index, 1)
      }
    },
  }
}

/** The plugin's own row, as the Loader builds it. */
function ownRow(options = {}) {
  return { entry: { options: { id: 'openrouter-plus', name: 'dsh-openrouter-plus', config: options } }, inherited: {}, override: options }
}

/** The `llm-pi-ai` row with the given providers. */
function piAiRow(providers) {
  const config = { providers }
  return { entry: { options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config } }, inherited: {}, override: config }
}

/** The suffix every clone's display name carries exactly once. */
const DISPLAY_SUFFIX = ' — OpenRouter Plus'

/** Count the non-overlapping occurrences of `needle` in `haystack`. */
function countOf(haystack, needle) {
  return haystack.split(needle).length - 1
}

/**
 * A synthetic tier family on one per-endpoint mount. `tid1` is never registered:
 * the bridge reads the target out of the base URL alone, which keeps these tests
 * about naming rather than about the target registry.
 *
 * @param {string} origin relay origin, e.g. `http://127.0.0.1:8791`
 * @param {Record<string, unknown>} [extra] further provider rows for the fixture
 */
function familyProviders(origin, extra = {}) {
  return {
    root: {
      displayName: 'openrouter-test',
      api: 'openai-completions',
      apiKeyEnv: 'OPENROUTER_API_KEY',
      baseURL: `${origin}/t/tid1/flex/v1`,
      models: [{ id: 'deepseek/deepseek-v4-flash-0731', name: 'DeepSeek: DeepSeek V4 Flash 0731' }],
    },
    plain: {
      displayName: 'Plain',
      api: 'openai-completions',
      baseURL: 'https://api.plain.dev/v1',
      models: [{ id: 'plain-large', name: 'Plain Large' }],
    },
    ...extra,
  }
}

/** Post JSON with the guard header the control layer requires. */
function postJson(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-oorp-client': 'web' },
    body: JSON.stringify(body),
  })
}

/** Wait until `probe()` resolves truthy, or fail after `timeoutMs`. */
async function waitFor(probe, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await probe()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('timed out waiting for the relay')
}

/** Drain a request body; the relay forwards JSON and the fake upstreams read it back. */
async function readRequestBody(req) {
  /** @type {Buffer[]} */
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

/** One `/models/<author>/<slug>/endpoints` answer for a set of precisions. */
function endpointListing(levels) {
  return {
    data: {
      endpoints: levels.map((quantization, index) => ({
        provider_name: `provider-${index}`,
        tag: `provider-${index}/${quantization}`,
        quantization,
        status: 'active',
      })),
    },
  }
}

test('normalizeConfig applies defaults and rejects nonsense', () => {
  const defaults = normalizeConfig(undefined)
  assert.equal(defaults.enabled, true)
  assert.equal(defaults.host, '127.0.0.1')
  assert.equal(defaults.port, 8791)
  assert.equal(defaults.upstream, 'https://openrouter.ai/api/v1')
  assert.equal(defaults.routes['/flex/v1'], 'flex')
  assert.equal(defaults.routes['/v1'], null)

  const custom = normalizeConfig({ port: 'nope', upstream: 'https://example.test/api/', routes: { 'flex/v1': 'FLEX' } })
  assert.equal(custom.port, 8791, 'a non-integer port falls back')
  assert.equal(custom.upstream, 'https://example.test/api', 'trailing slash is stripped')
  assert.equal(custom.routes['/flex/v1'], 'flex', 'mounts are normalised and tiers lowercased')

  assert.deepEqual(normalizeRoutes({}), normalizeConfig(undefined).routes, 'an empty map keeps the defaults')

  // Reasoning filling: `false` disables it, absent means evidence-only, a map is
  // the blanket fallback. Unknown levels and blank wires are dropped.
  assert.equal(normalizeConfig(undefined).reasoningEfforts, null)
  assert.equal(normalizeConfig({ reasoningEfforts: false }).reasoningEfforts, false)
  assert.deepEqual(
    normalizeConfig({ reasoningEfforts: { off: null, low: 'low', medium: '   ', bogus: 'x' } }).reasoningEfforts,
    { off: null, low: 'low' },
  )
})

test('the sidebar card is on unless it was switched off', () => {
  // Absent means on: the card is part of the feature, not an opt-in.
  assert.equal(normalizeConfig(undefined).usageWidget.enabled, true)
  assert.equal(normalizeConfig({}).usageWidget.enabled, true)
  assert.equal(normalizeConfig({ usageWidget: { enabled: true } }).usageWidget.enabled, true)
  assert.equal(normalizeConfig({ usageWidget: { enabled: false } }).usageWidget.enabled, false)
  // A hand-edited row may write the whole setting as the bare boolean; both read the
  // same, and anything else stays on rather than hiding the card by accident.
  assert.equal(normalizeConfig({ usageWidget: false }).usageWidget.enabled, false)
  assert.equal(normalizeUsageWidget(false), false)
  assert.equal(normalizeUsageWidget({ enabled: false }), false)
  assert.equal(normalizeUsageWidget('false'), true)
  assert.equal(normalizeUsageWidget({ enabled: 'no' }), true)
  assert.equal(normalizeUsageWidget(null), true)
  // `/status` answers the object, so the card has one shape to read either way.
  assert.deepEqual(normalizeConfig({ usageWidget: false }).usageWidget, { enabled: false })
})

test('the user identifier is off unless a usable one is configured', () => {
  // Off by default, and the switch *is* the identifier: there is nothing to send without
  // one, so an enabled row that carries none reads as off rather than sending an empty
  // string that OpenRouter would fold into the account-level identity.
  assert.deepEqual(normalizeConfig(undefined).userTracking, { enabled: false, id: '' })
  assert.deepEqual(normalizeConfig({}).userTracking, { enabled: false, id: '' })
  assert.deepEqual(normalizeUserTracking(undefined), { enabled: false, id: '' })
  assert.deepEqual(normalizeUserTracking({ enabled: true }), { enabled: false, id: '' }, 'no id, nothing to send')
  assert.deepEqual(
    normalizeUserTracking({ id: 'employee_123' }),
    { enabled: false, id: 'employee_123' },
    'an id alone does not turn it on',
  )
  assert.deepEqual(
    normalizeUserTracking({ enabled: true, id: ' employee_123 ' }),
    { enabled: true, id: 'employee_123' },
    'the value is trimmed',
  )
  // A bare boolean cannot name an identifier, and guessing one would be inventing an
  // identity — so unlike `usageWidget`, a bare value is not accepted as the setting.
  assert.deepEqual(normalizeUserTracking(true), { enabled: false, id: '' })
  assert.deepEqual(normalizeUserTracking(false), { enabled: false, id: '' })
  // The identifier is an opaque identity: case is preserved, because the value is what
  // OpenRouter matches against, and only a blank or oversized one is no identifier.
  assert.equal(normalizeUserId('  Employee_123  '), 'Employee_123')
  assert.equal(normalizeUserId(''), '')
  assert.equal(normalizeUserId('   '), '')
  assert.equal(normalizeUserId(7), '')
  assert.equal(normalizeUserId(null), '')
  assert.equal(normalizeUserId('x'.repeat(USER_ID_MAX)), 'x'.repeat(USER_ID_MAX))
  assert.equal(normalizeUserId('x'.repeat(USER_ID_MAX + 1)), '')
  // The same value is echoed in a response header, so a value Node cannot write into one is
  // refused at the seam — otherwise enabling the switch would turn every response into a 502.
  assert.equal(normalizeUserId('dsh-\u65e5\u672c'), '', 'non-ASCII cannot be a header value')
  assert.equal(normalizeUserId('bad\nvalue'), '', 'a control character is not an identifier')
  assert.equal(normalizeUserId('two words'), 'two words', 'printable ASCII, spaces included')
  assert.deepEqual(
    normalizeUserTracking({ enabled: true, id: 'dsh-\u65e5\u672c' }),
    { enabled: false, id: '' },
    'an unusable id reads as off',
  )
  // A generated identifier is random, prefixed, and safe in a JSON body and a log line.
  const first = generateUserId()
  assert.match(first, /^dsh-[0-9a-f]{32}$/)
  assert.notEqual(first, generateUserId())
})
test('the provider list states every fact it has unless one was switched off', () => {
  // On by default, one flag per fact. A fact the listing omits is already dropped row by
  // row, so "on" never prints an empty column — it only stops a fact appearing late.
  assert.deepEqual(normalizeProviderFacts(undefined), {
    precision: true,
    price: true,
    uptime: true,
    throughput: true,
    latency: true,
    percentiles: 'p50',
    sort: 'default',
  })
  assert.deepEqual(normalizeConfig(undefined).providerFacts, normalizeProviderFacts(undefined))
  assert.equal(normalizeProviderFacts({ latency: false }).latency, false, 'an explicit false is the only off')
  // Anything that is not a real `false` keeps the fact on, so a typo cannot hide a column.
  assert.equal(normalizeProviderFacts({ price: 'no' }).price, true)
  assert.equal(normalizeProviderFacts({ uptime: 0 }).uptime, true)
  assert.equal(normalizeProviderFacts(null).throughput, true)
  assert.equal(normalizeProviderFacts(false).precision, true)
  // The percentile choice is the one value with a vocabulary of its own; anything else
  // falls back to p50, the single number that is honest for both speed fields.
  assert.equal(normalizeProviderFacts({ percentiles: 'p50p90' }).percentiles, 'p50p90')
  assert.equal(normalizeProviderFacts({ percentiles: 'P50P90' }).percentiles, 'p50')
  assert.equal(normalizeProviderFacts({ percentiles: 'p99' }).percentiles, 'p50')
  assert.equal(normalizeProviderFacts({}).percentiles, 'p50')
  // The sort is the second value with a vocabulary of its own. It is not a fact: it decides
  // the order the same rows read in, and anything unrecognised falls back to the Host's own
  // order rather than to a sort nobody asked for.
  for (const sort of PROVIDER_SORTS) {
    assert.equal(normalizeProviderFacts({ sort }).sort, sort)
  }
  assert.equal(normalizeProviderFacts({ sort: 'fastest' }).sort, 'default')
  assert.equal(normalizeProviderFacts({ sort: 'THROUGHPUT' }).sort, 'default')
})

test('boots the relay, serves control endpoints, and stops cleanly', async (t) => {
  const port = await freePort()
  const { ctx, logs, dispose } = createFakeContext()

  /* A failure anywhere below would otherwise skip `dispose()` and leave the listener
     bound, which keeps the process alive: the suite hangs instead of reporting a
     failure. The test still asserts the shutdown itself; this is only the net. */
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await dispose()
  }
  t.after(stop)

  apply(ctx, { port, portFallback: false })

  const origin = `http://127.0.0.1:${port}`
  const status = await waitFor(async () => {
    try {
      const response = await fetch(`${origin}/__openrouter-plus/status`)
      return response.ok ? response : null
    } catch {
      return null
    }
  })

  const payload = await status.json()
  assert.equal(payload.ok, true)
  assert.equal(payload.address.port, port)
  assert.equal(payload.upstream, 'https://openrouter.ai/api/v1')
  assert.deepEqual(payload.tiers.sort(), ['auto', 'default', 'fast', 'flex', 'priority', 'scale', 'ultrafast'])
  assert.equal(payload.metrics.requests, 0)
  assert.equal(payload.metrics.effectiveMultiplier, 0)
  assert.ok(logs.some((line) => line.includes('relay listening')), 'startup is logged')

  const health = await (await fetch(`${origin}/__openrouter-plus/health`)).json()
  assert.equal(health.ok, true)
  assert.equal(health.version, PACKAGE_VERSION, '/health reports the version package.json ships')
  assert.equal(typeof health.uptimeMs, 'number')

  // CORS is reflected for a loopback GUI origin only
  const loopback = await fetch(`${origin}/__openrouter-plus/health`, {
    headers: { origin: 'http://127.0.0.1:3080' },
  })
  assert.equal(loopback.headers.get('access-control-allow-origin'), 'http://127.0.0.1:3080')
  const foreign = await fetch(`${origin}/__openrouter-plus/health`, {
    headers: { origin: 'https://evil.example' },
  })
  assert.equal(foreign.headers.get('access-control-allow-origin'), null)

  /* A preflight is answered for the GUI, and a POST without the guard header is refused.
     This is also where the *missing*-header refusal lives rather than in a boot of its
     own: it is one branch of one wrapper, and a second instance would only repeat the
     assertion. The message is part of the contract now that the accepted set has widened
     — a hand-written `curl` that gets it wrong should learn the vocabulary from the
     refusal, not from the source. */
  const preflight = await fetch(`${origin}/__openrouter-plus/routes/attach`, {
    method: 'OPTIONS',
    headers: { origin: 'http://127.0.0.1:3080' },
  })
  assert.equal(preflight.status, 204)
  const unguarded = await fetch(`${origin}/__openrouter-plus/routes/attach`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  assert.equal(unguarded.status, 403)
  const unguardedMessage = (await unguarded.json()).error.message
  assert.ok(unguardedMessage.includes('web'), 'a write with no guard header is refused, and the page is named')
  assert.ok(unguardedMessage.includes('tui'), 'the terminal is named beside it')

  /* A read needs no guard header at all — the gate is on writes only. `/status` is already
     read without one at the top of this test (the wait only proceeds on a 2xx), so the
     assertion is stated rather than merely relied upon, and folded in here for the same
     reason as the refusal above: it is the same wrapper's other branch. */
  const unguardedRead = await fetch(`${origin}/__openrouter-plus/status`)
  assert.equal(unguardedRead.status, 200, 'a read answers without the guard header')

  // targets answers even when configEditor is unavailable
  const targets = await (await fetch(`${origin}/__openrouter-plus/targets`)).json()
  assert.equal(targets.available, false)
  assert.deepEqual(targets.sources, [])
  assert.ok(targets.reason.includes('configEditor'))

  // the repair endpoint answers to the same guard: no header, no write
  const unguardedRepair = await fetch(`${origin}/__openrouter-plus/routes/repair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(unguardedRepair.status, 403)
  const guardedRepair = await fetch(`${origin}/__openrouter-plus/routes/repair`, {
    method: 'POST',
    headers: { 'x-oorp-client': 'web' },
  })
  assert.equal(guardedRepair.status, 500, 'without configEditor a repair fails loudly')
  assert.match((await guardedRepair.json()).error.message, /configuration editor is not available/i)

  // a guarded attach validates the row before it touches config: no such row is a 400,
  // and the read it needs an editor for is what a repair reports as a 500 (above)
  const attach = await fetch(`${origin}/__openrouter-plus/routes/attach`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-oorp-client': 'web' },
    body: JSON.stringify({ route: 'openrouter', upstream: 'https://openrouter.ai/api/v1' }),
  })
  assert.equal(attach.status, 400)
  assert.match((await attach.json()).error.message, /no provider route named "openrouter"/)

  // The preset table answers with no configEditor at all: it is Session state, not config.
  const tier = await (await fetch(`${origin}/__openrouter-plus/tier?session=abc`)).json()
  assert.equal(tier.ok, true)
  assert.equal(tier.session, 'abc')
  assert.equal(tier.chosen, null, 'a fresh Session has chosen nothing')
  assert.equal(tier.default, 'none', 'an unconfigured profile passes through')
  assert.equal(tier.preset, tier.default, 'and therefore runs on the configured default')
  assert.deepEqual(tier.presets, [
    'none',
    'standard',
    'fastest',
    'fastest-standard',
    'cheapest',
    'flex',
    'priority',
    'ultra',
    'floor',
  ])
  assert.deepEqual(tier.wire, { serviceTier: null, sort: null, variant: null })

  // A POST records the choice for that Session only, and a blank preset clears it.
  const chosen = await postJson(`${origin}/__openrouter-plus/tier`, { session: 'abc', preset: 'priority' })
  assert.equal(chosen.status, 200)
  const chosenBody = await chosen.json()
  assert.equal(chosenBody.chosen, 'priority')
  assert.equal(chosenBody.preset, 'priority')
  assert.deepEqual(chosenBody.wire, { serviceTier: 'priority', sort: null, variant: null })

  // The tier-era spelling still maps onto the preset that sends the same thing.
  const legacy = await (await postJson(`${origin}/__openrouter-plus/tier`, { session: 'abc', tier: 'fast' })).json()
  assert.equal(legacy.preset, 'priority', '`fast` is a spelling of priority')

  // A sort preset names no tier: the wire recipe is where that asymmetry is kept.
  const cheapest = await (
    await postJson(`${origin}/__openrouter-plus/tier`, { session: 'abc', preset: 'cheapest' })
  ).json()
  assert.equal(cheapest.preset, 'cheapest')
  assert.deepEqual(cheapest.wire, { serviceTier: null, sort: 'price', variant: null })

  const other = await (await fetch(`${origin}/__openrouter-plus/tier?session=def`)).json()
  assert.equal(other.chosen, null, 'another Session keeps its own choice')
  const cleared = await (await postJson(`${origin}/__openrouter-plus/tier`, { session: 'abc' })).json()
  assert.equal(cleared.chosen, null)
  assert.equal(cleared.preset, cleared.default)
  const badPreset = await postJson(`${origin}/__openrouter-plus/tier`, { session: 'abc', preset: 'turbo' })
  assert.equal(badPreset.status, 400, 'an unknown preset is refused')
  const noSession = await postJson(`${origin}/__openrouter-plus/tier`, { preset: 'priority' })
  assert.equal(noSession.status, 400, 'the Session is required')

  await stop()

  await waitFor(async () => {
    try {
      await fetch(`${origin}/__openrouter-plus/health`)
      return false
    } catch {
      return true
    }
  })
})

test('the sidebar flag is written through the guarded control API, and only to the plugin row', async (t) => {
  const port = await freePort()
  const editor = createFakeEditor([ownRow({ host: '127.0.0.1', port })])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  // A leaked listener keeps the runner's event loop alive, so cleanup is registered
  // before the first assertion can throw.
  t.after(dispose)
  apply(ctx, { port, portFallback: false })

  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  // The card reads the flag off /status: one object shape whether the config wrote a
  // bare boolean or `{ enabled }`.
  assert.deepEqual((await (await fetch(`${origin}/__openrouter-plus/status`)).json()).usageWidget, { enabled: true })

  const widgetUrl = `${origin}/__openrouter-plus/widget`
  // Every control write carries the guard header; without it nothing is written.
  const unguarded = await fetch(widgetUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  })
  assert.equal(unguarded.status, 403)
  assert.equal(editor.writes.length, 0, 'an unguarded write must not reach the config')

  // The flag hides a card, so `enabled` must be a real boolean rather than a value
  // that happens to be falsy.
  for (const body of [{}, { enabled: 'false' }, { enabled: 0 }]) {
    assert.equal((await postJson(widgetUrl, body)).status, 400, `${JSON.stringify(body)} is a bad request`)
  }
  assert.equal(editor.writes.length, 0)

  // The accepted shape is one config edit on the plugin's own row, and nothing else
  // in the profile is touched.
  const written = await postJson(widgetUrl, { enabled: false })
  assert.equal(written.status, 200)
  assert.deepEqual(await written.json(), { ok: true, usageWidget: { enabled: false } })
  assert.equal(editor.writes.length, 1)
  assert.equal(editor.writes[0].entry, editor.rows[0].entry, 'the plugin row is the only row written')
  assert.deepEqual(editor.writes[0].next, { host: '127.0.0.1', port, usageWidget: { enabled: false } })
  // The next boot reads the flag back off the row, bare or boxed.
  assert.equal(normalizeConfig(editor.writes[0].next).usageWidget.enabled, false)
})

test('the provider-facts preference is read and written through the control API', async (t) => {
  const port = await freePort()
  const editor = createFakeEditor([ownRow({ host: '127.0.0.1', port })])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  t.after(dispose)
  apply(ctx, { port, portFallback: false })

  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const factsUrl = `${origin}/__openrouter-plus/provider-facts`
  const defaults = { precision: true, price: true, uptime: true, throughput: true, latency: true, percentiles: 'p50', sort: 'default' }
  // The page reads the whole object even when the row wrote nothing at all.
  assert.deepEqual(await (await fetch(factsUrl)).json(), { ok: true, providerFacts: defaults })
  // It is a display preference, so it stays off the endpoint the sidebar card polls.
  assert.equal('providerFacts' in (await (await fetch(`${origin}/__openrouter-plus/status`)).json()), false)

  // Every control write carries the guard header; without it nothing is written.
  const unguarded = await fetch(factsUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerFacts: { latency: false } }),
  })
  assert.equal(unguarded.status, 403)
  assert.equal(editor.writes.length, 0, 'an unguarded write must not reach the config')

  // A partial object is stored as the normalised object, so the row reads back the same
  // shape the page will send next time.
  const expected = { ...defaults, latency: false, percentiles: 'p50p90' }
  const written = await postJson(factsUrl, { providerFacts: { latency: false, percentiles: 'p50p90' } })
  assert.equal(written.status, 200)
  assert.deepEqual(await written.json(), { ok: true, providerFacts: expected })
  assert.equal(editor.writes.length, 1)
  assert.equal(editor.writes[0].entry, editor.rows[0].entry, 'the plugin row is the only row written')
  assert.deepEqual(editor.writes[0].next, { host: '127.0.0.1', port, providerFacts: expected })
  // A write reloads the plugin in the real Host, so what proves it stuck is the row it
  // wrote and the config the next boot reads off it — not a second GET against this
  // instance, whose config was read before the write.
  assert.deepEqual(normalizeConfig(editor.writes[0].next).providerFacts, expected)

  // The sort travels in the same object, and is written by the same call: it is what makes
  // the menu's order a preference rather than a per-page choice.
  const sorted = { ...defaults, sort: 'throughput' }
  const sortWrite = await postJson(factsUrl, { providerFacts: { sort: 'throughput' } })
  assert.equal(sortWrite.status, 200)
  assert.deepEqual(await sortWrite.json(), { ok: true, providerFacts: sorted })
  assert.deepEqual(normalizeConfig(editor.writes[1].next).providerFacts.sort, 'throughput')

  // Nonsense in a field is not a reason to refuse the write: it normalises to the default,
  // which is how a hand-edited row keeps working.
  const tolerant = await postJson(factsUrl, {
    providerFacts: { price: 'no', percentiles: 'p99', sort: 'fastest' },
  })
  assert.equal(tolerant.status, 200)
  assert.deepEqual(await tolerant.json(), { ok: true, providerFacts: defaults })
})


test('the user-tracking switch is written through the guarded control API, and mints one identifier', async (t) => {
  const port = await freePort()
  const editor = createFakeEditor([ownRow({ host: '127.0.0.1', port })])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  t.after(dispose)
  apply(ctx, { port, portFallback: false })

  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const url = `${origin}/__openrouter-plus/user-tracking`
  // Off by default, and the settings page draws its switch from the snapshot it already
  // polls, so /status carries the same object /user-tracking answers.
  assert.deepEqual(await (await fetch(url)).json(), { ok: true, userTracking: { enabled: false, id: '' } })
  assert.deepEqual(
    (await (await fetch(`${origin}/__openrouter-plus/status`)).json()).userTracking,
    { enabled: false, id: '' },
  )

  // Every control write carries the guard header; without it nothing is written.
  const unguarded = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  })
  assert.equal(unguarded.status, 403)
  assert.equal(editor.writes.length, 0, 'an unguarded write must not reach the config')

  // The switch is a real boolean, not a value that happens to be truthy.
  for (const body of [{}, { enabled: 'true' }, { enabled: 1 }]) {
    assert.equal((await postJson(url, body)).status, 400, `${JSON.stringify(body)} is a bad request`)
  }
  // A malformed body is a client error, not a server one.
  const malformed = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-oorp-client': 'web' },
    body: 'not json',
  })
  assert.equal(malformed.status, 400)
  // Over the control-body cap is a client error that actually reaches the caller, rather
  // than a cut socket: this used to destroy the connection before the answer was written.
  const oversized = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-oorp-client': 'web' },
    body: JSON.stringify({ enabled: true, padding: 'x'.repeat(200 * 1024) }),
  })
  assert.equal(oversized.status, 413)
  assert.equal(editor.writes.length, 0)

  // Turning it on mints the identifier in the same write: a switch with no id would be off
  // by normalization, so the two are one preference. Only the plugin's own row is written.
  const enabled = await postJson(url, { enabled: true })
  assert.equal(enabled.status, 200)
  const enabledBody = await enabled.json()
  assert.equal(enabledBody.ok, true)
  assert.equal(enabledBody.userTracking.enabled, true)
  assert.match(enabledBody.userTracking.id, /^dsh-[0-9a-f]{32}$/)
  const id = enabledBody.userTracking.id
  // /status reports the value this process just wrote, before the reload that write causes:
  // otherwise the page would read its own click back as the old value for a poll or two.
  assert.deepEqual(
    (await (await fetch(`${origin}/__openrouter-plus/status`)).json()).userTracking,
    { enabled: true, id },
  )
  assert.equal(editor.writes.length, 1)
  assert.equal(editor.writes[0].entry, editor.rows[0].entry, 'the plugin row is the only row written')
  assert.deepEqual(editor.writes[0].next, { host: '127.0.0.1', port, userTracking: { enabled: true, id } })

  // Turning it off keeps the identifier, and turning it back on sends the same value: a new
  // identity per toggle would break the upstream isolation the field exists for.
  const disabled = await postJson(url, { enabled: false })
  assert.equal(disabled.status, 200)
  assert.deepEqual((await disabled.json()).userTracking, { enabled: false, id })
  const reenabled = await postJson(url, { enabled: true })
  assert.equal(reenabled.status, 200)
  assert.deepEqual((await reenabled.json()).userTracking, { enabled: true, id })

  // The live read follows the row, not the config this process booted with.
  assert.deepEqual((await (await fetch(url)).json()).userTracking, { enabled: true, id })
  // ...and the next boot reads the same preference back off the row.
  assert.deepEqual(normalizeConfig(editor.writes[0].next).userTracking, { enabled: true, id })
})

test('a hand-written identifier is used verbatim and never regenerated', async (t) => {
  // The escape hatch for an organization: an id registered through OpenRouter's
  // external-users API must be sent exactly as registered, and the page's switch must not
  // replace it with a generated one.
  const port = await freePort()
  const editor = createFakeEditor([
    ownRow({ host: '127.0.0.1', port, userTracking: { enabled: true, id: 'employee_123' } }),
  ])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  t.after(dispose)
  apply(ctx, editor.rows[0].entry.options.config)

  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const url = `${origin}/__openrouter-plus/user-tracking`
  assert.deepEqual(await (await fetch(url)).json(), { ok: true, userTracking: { enabled: true, id: 'employee_123' } })
  assert.deepEqual(
    (await (await fetch(`${origin}/__openrouter-plus/status`)).json()).userTracking,
    { enabled: true, id: 'employee_123' },
  )

  // Off then on again is still the same identity, and no generated one replaces it.
  assert.deepEqual(
    (await (await postJson(url, { enabled: false })).json()).userTracking,
    { enabled: false, id: 'employee_123' },
  )
  assert.deepEqual(
    (await (await postJson(url, { enabled: true })).json()).userTracking,
    { enabled: true, id: 'employee_123' },
  )
})

test('an enabled switch with no identifier reads as off, and says so once', async (t) => {
  const port = await freePort()
  const { ctx, logs, dispose } = createFakeContext()
  t.after(dispose)
  apply(ctx, { port, portFallback: false, userTracking: { enabled: true } })

  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  assert.deepEqual(
    (await (await fetch(`${origin}/__openrouter-plus/status`)).json()).userTracking,
    { enabled: false, id: '' },
  )
  // A hand-edited row that asks for the feature without an identifier is a misconfiguration,
  // and the one place it can be seen is the Host log.
  assert.ok(
    logs.some((line) => line.includes('userTracking is enabled but carries no usable id')),
    'the boot says the switch cannot send anything',
  )
})

test('a saved identifier rides every relayed request after a reload', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  /** @type {Array<Record<string, any>>} */
  const bodies = []
  const upstream = http.createServer(async (req, res) => {
    bodies.push(JSON.parse((await readRequestBody(req)).toString('utf8')))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => {
    upstream.closeAllConnections?.()
    upstream.close(() => resolve(undefined))
  }))

  const editor = createFakeEditor([ownRow({
    host: '127.0.0.1',
    port,
    portFallback: false,
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
  })])
  const first = createFakeContext({ configEditor: editor })
  let firstStopped = false
  t.after(async () => {
    if (!firstStopped) await first.dispose()
  })
  apply(first.ctx, editor.rows[0].entry.options.config)
  const origin = `http://127.0.0.1:${port}`
  const ready = () => waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })
  await ready()

  // The switch mints the identifier and stores it in the plugin row.
  const enabled = await (await postJson(`${origin}/__openrouter-plus/user-tracking`, { enabled: true })).json()
  const id = enabled.userTracking.id
  assert.equal(editor.rows[0].entry.options.config.userTracking.id, id)
  await first.dispose()
  firstStopped = true

  // Re-apply the row the editor wrote, as the Loader does on reload. Every relayed request
  // now carries the identifier — Session or no Session, because it is not a recipe.
  const reloaded = createFakeContext({ configEditor: editor })
  t.after(reloaded.dispose)
  apply(reloaded.ctx, editor.rows[0].entry.options.config)
  await ready()

  const response = await fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session-id': 'sess-1' },
    body: JSON.stringify({ model: 'example/model', messages: [] }),
  })
  assert.equal(response.status, 200)
  assert.equal(bodies[0].user, id, 'the request carries the stored identifier')
  assert.equal(response.headers.get('x-oorp-user'), id)

  // A request with no Session at all carries it too: this is an installation preference,
  // not a per-conversation one.
  const anonymous = await fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'example/model', messages: [] }),
  })
  assert.equal(anonymous.status, 200)
  assert.equal(bodies[1].user, id)

  // Turning it off is a write too. It keeps the identifier for the next enable, and the row
  // the next boot reads is off — which the relay's own "off writes nothing" is tested
  // against directly in test/proxy.test.mjs.
  const disabled = await postJson(`${origin}/__openrouter-plus/user-tracking`, { enabled: false })
  assert.equal(disabled.status, 200)
  assert.deepEqual(editor.rows[0].entry.options.config.userTracking, { enabled: false, id })
  assert.equal(
    normalizeConfig(editor.rows[0].entry.options.config).userTracking.enabled,
    false,
    'the next boot reads the switch as off',
  )
})

test('booting with the card switched off still reports the cost telemetry', async (t) => {
  // Hiding the card hides a surface, not the numbers: the settings page shows the
  // same spend, so /status keeps its full metrics contract.
  const port = await freePort()
  const { ctx, dispose } = createFakeContext()
  t.after(dispose)
  apply(ctx, { port, portFallback: false, usageWidget: false })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const payload = await (await fetch(`${origin}/__openrouter-plus/status`)).json()
  assert.deepEqual(payload.usageWidget, { enabled: false })
  for (const key of ['costUsd', 'todayUsd', 'byModel', 'byModelAll', 'days', 'byTier']) {
    assert.equal(key in payload.metrics, true, `metrics.${key} is part of /status`)
  }
  assert.equal(Array.isArray(payload.metrics.days), true)
  assert.equal(Array.isArray(payload.metrics.byModel), true)
})

test('enabled: false binds nothing', async () => {
  const port = await freePort()
  const { ctx, logs, dispose } = createFakeContext()

  apply(ctx, { enabled: false, port })

  let listening = true
  try {
    await fetch(`http://127.0.0.1:${port}/__openrouter-plus/health`)
  } catch {
    listening = false
  }
  assert.equal(listening, false, 'enabled: false must not bind a port')
  assert.ok(logs.some((line) => line.includes('disabled by config')))
  await dispose()
})

test('config writes escape the HMR transaction context the listener inherited', async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks')
  const { outsideHmrTransaction } = await import('../index.js')
  const executing = new AsyncLocalStorage()

  // A listener created inside `runExclusive` inherits the store, so every later
  // request looks like a nested transaction and configEditor.edit() refuses.
  const asNestedRequest = () => executing.run(true, async () => outsideHmrTransaction(ctx, () => executing.getStore()))

  const ctx = { get: () => ({ executing }) }
  assert.equal(await asNestedRequest(), undefined, 'the mutation runs with an empty store')

  // Without HMR the plain call is already correct.
  const bare = { get: () => undefined }
  assert.equal(outsideHmrTransaction(bare, () => 'plain'), 'plain')

  // A throwing or absent `get` must not break route creation.
  assert.equal(outsideHmrTransaction({ get: () => { throw new Error('no such service') } }, () => 'safe'), 'safe')
  assert.equal(outsideHmrTransaction(undefined, () => 'safe'), 'safe')

  // An unexpected hmr shape falls back instead of throwing.
  assert.equal(outsideHmrTransaction({ get: () => ({}) }, () => 'fallback'), 'fallback')
})

test('normalizeTargets keeps only usable mounts', () => {
  const config = normalizeConfig({
    targets: {
      'acme-gw-9f3a': { upstream: 'https://api.acme.dev/v1/', tier: 'FLEX' },
      'passthrough': { upstream: 'http://127.0.0.1:9000/v1' },
      'Bad Id': { upstream: 'https://example.test/v1' },
      '../escape': { upstream: 'https://example.test/v1' },
      'ftp-target': { upstream: 'ftp://example.test/v1' },
      'no-url': {},
      'bad-tier': { upstream: 'https://example.test/v1', tier: 'turbo' },
    },
  })
  assert.deepEqual(Object.keys(config.targets).sort(), ['acme-gw-9f3a', 'bad-tier', 'passthrough'])
  assert.deepEqual(config.targets['acme-gw-9f3a'], {
    upstream: 'https://api.acme.dev/v1',
    tier: 'flex',
    provider: 'openrouter',
  })
  assert.equal(config.targets.passthrough.tier, null, 'no tier is a passthrough mount')
  assert.equal(config.targets.passthrough.provider, 'openrouter', 'an unknown host keeps the legacy provider')
  assert.equal(config.targets['bad-tier'].tier, null, 'an unknown tier is not guessed at')
})

test('registers a target, attaches a provider, and detaches it again', async (t) => {
  const port = await freePort()
  const editor = createFakeEditor([
    ownRow({ host: '127.0.0.1', port }),
    piAiRow({
      acme: {
        displayName: 'Acme Gateway',
        api: 'openai-completions',
        baseURL: 'https://api.acme.dev/v1',
        models: [{ id: 'acme-large', name: 'Acme Large' }],
      },
    }),
  ])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  t.after(dispose)
  apply(ctx, { port, portFallback: false })
  const origin = `http://127.0.0.1:${port}`

  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  // 1. Register the endpoint the operator typed. No tier means pure passthrough.
  const registered = await postJson(`${origin}/__openrouter-plus/targets/register`, {
    upstream: 'https://api.acme.dev/v1',
  })
  assert.equal(registered.status, 200)
  const registration = await registered.json()
  assert.equal(registration.ok, true)
  assert.equal(registration.target.upstream, 'https://api.acme.dev/v1')
  assert.equal(registration.target.tier, null)
  assert.equal(registration.target.provider, 'openrouter')
  assert.match(registration.target.id, /^[a-z0-9][a-z0-9_-]{0,31}$/)
  assert.equal(registration.baseURL, `${origin}/t/${registration.target.id}/v1`)
  assert.deepEqual(editor.rows[0].entry.options.config.targets, {
    [registration.target.id]: { upstream: 'https://api.acme.dev/v1', tier: null, provider: 'openrouter' },
  })

  // The same endpoint again is the same target: registering is idempotent.
  const again = await (await postJson(`${origin}/__openrouter-plus/targets/register`, {
    upstream: 'https://api.acme.dev/v1',
  })).json()
  assert.equal(again.target.id, registration.target.id)
  assert.equal(again.created, false)
  assert.equal(editor.writes.length, 1, 'a repeat registration writes nothing')

  // 2. Attach a provider row: its base URL becomes the mount, nothing else changes.
  //    A tier in the body is ignored — the tier is a per-Session wire field now, so the
  //    row goes to the bare mount and one row serves every tier.
  const attached = await postJson(`${origin}/__openrouter-plus/routes/attach`, {
    route: 'acme',
    upstream: 'https://api.acme.dev/v1',
    tier: 'flex',
  })
  assert.equal(attached.status, 200)
  const attachResult = await attached.json()
  const mount = `${origin}/t/${registration.target.id}/v1`
  assert.equal(attachResult.baseURL, mount)
  assert.equal(attachResult.changed, true)
  assert.equal(attachResult.target.tier, null, 'attaching pins no tier')
  const providers = editor.rows[1].entry.options.config.providers
  assert.equal(providers.acme.baseURL, mount)
  assert.equal(providers.acme.api, 'openai-completions', 'the protocol is untouched')
  assert.deepEqual(providers.acme.models, [{ id: 'acme-large', name: 'Acme Large' }], 'models are untouched')

  // 3. The target table reports which row is on it, derived from the profile.
  const snapshot = await (await fetch(`${origin}/__openrouter-plus/targets`)).json()
  assert.equal(snapshot.custom.length, 1)
  assert.equal(snapshot.custom[0].route, 'acme')
  assert.equal(snapshot.custom[0].tier, null)
  assert.equal(snapshot.custom[0].provider, 'openrouter')
  assert.equal(snapshot.custom[0].baseURL, mount)

  // 3b. Re-attaching is idempotent and still pins no tier: a caller that echoes the mount
  //     back as `upstream` is understood (the registry holds the real endpoint).
  const writesBefore = editor.writes.length
  const retiered = await postJson(`${origin}/__openrouter-plus/routes/attach`, {
    route: 'acme',
    upstream: mount,
    tier: 'fast',
  })
  assert.equal(retiered.status, 200)
  const retieredBody = await retiered.json()
  assert.equal(retieredBody.target.id, registration.target.id, 'the same endpoint keeps the same target')
  assert.equal(retieredBody.target.tier, null)
  assert.equal(retieredBody.baseURL, mount)
  assert.equal(retieredBody.changed, false, 'the row already sits on the bare mount')
  assert.equal(editor.writes.length, writesBefore, 'a no-op attach writes nothing')
  assert.equal(editor.rows[1].entry.options.config.providers.acme.api, 'openai-completions')

  // 4. Detach without an id: the target is derived from the mount the row sits on.
  const detached = await postJson(`${origin}/__openrouter-plus/routes/detach`, { route: 'acme' })
  assert.equal(detached.status, 200)
  const detachedBody = await detached.json()
  assert.equal(detachedBody.changed, true)
  assert.equal(detachedBody.target.id, registration.target.id)
  assert.equal(detachedBody.baseURL, 'https://api.acme.dev/v1')
  assert.equal(
    editor.rows[1].entry.options.config.providers.acme.baseURL,
    'https://api.acme.dev/v1',
    'the provider is back on its own endpoint',
  )

  await dispose()
})

test('refuses to attach an endpoint that is not http(s) or is this relay', async () => {
  const port = await freePort()
  const editor = createFakeEditor([ownRow({ host: '127.0.0.1', port }), piAiRow({ acme: { baseURL: 'https://api.acme.dev/v1' } })])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  apply(ctx, { port, portFallback: false })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  for (const body of [
    { route: 'acme', upstream: 'not-a-url' },
    { route: 'acme', upstream: 'ftp://example.test/v1' },
    { route: 'acme', upstream: `${origin}/flex/v1` },
    { route: 'acme', upstream: 'https://api.acme.dev/v1', tier: 'turbo' },
  ]) {
    const response = await postJson(`${origin}/__openrouter-plus/routes/attach`, body)
    assert.equal(response.status, 400, `${JSON.stringify(body)} is a client error`)
    assert.equal(editor.writes.length, 0, 'a rejected attach writes nothing')
  }

  await dispose()
})

test('a typo cannot leave a target behind, and a foreign target cannot be restored', async () => {
  const port = await freePort()
  const editor = createFakeEditor([
    ownRow({ host: '127.0.0.1', port }),
    piAiRow({ acme: { baseURL: 'https://api.acme.dev/v1' } }),
  ])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  apply(ctx, { port, portFallback: false })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  // An unknown provider must not register a target: the row has to exist first.
  const typo = await postJson(`${origin}/__openrouter-plus/routes/attach`, {
    route: 'acmee',
    upstream: 'https://api.acme.dev/v1',
    tier: 'flex',
  })
  assert.equal(typo.status, 400)
  assert.match((await typo.json()).error.message, /no provider route named "acmee"/)
  assert.equal(editor.writes.length, 0, 'a typo writes nothing at all')

  // Detaching a row that never went through the relay is refused, not guessed at.
  const stray = await postJson(`${origin}/__openrouter-plus/routes/detach`, { route: 'acme' })
  assert.equal(stray.status, 400)
  assert.match((await stray.json()).error.message, /nothing to restore/)

  // Attach for real, then try to re-point the same row at a DIFFERENT endpoint.
  const attached = await (await postJson(`${origin}/__openrouter-plus/routes/attach`, {
    route: 'acme',
    upstream: 'https://api.acme.dev/v1',
    tier: 'flex',
  })).json()
  const elsewhere = await postJson(`${origin}/__openrouter-plus/routes/attach`, {
    route: 'acme',
    upstream: 'https://other.example/v1',
    tier: 'flex',
  })
  assert.equal(elsewhere.status, 400, 'a routed row may be re-tiered, not re-homed')
  assert.match((await elsewhere.json()).error.message, /detach it before routing it to a different endpoint/)
  assert.equal(
    editor.rows[1].entry.options.config.providers.acme.baseURL,
    attached.baseURL,
    'the row keeps the mount it had',
  )

  await dispose()
})

test('switching a Session tier writes no config; only the default is persisted', async () => {
  const port = await freePort()
  const editor = createFakeEditor([
    ownRow({ host: '127.0.0.1', port }),
    piAiRow({ acme: { baseURL: 'https://api.acme.dev/v1' } }),
  ])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  apply(ctx, { port, portFallback: false })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const set = (body) => postJson(`${origin}/__openrouter-plus/tier`, body)

  // A Session's choice is runtime state: writing the plugin row here would reload the
  // plugin and restart the listener on every switch, mid-conversation.
  assert.equal((await set({ session: 'a', preset: 'flex' })).status, 200)
  assert.equal((await set({ session: 'b', preset: 'priority' })).status, 200)
  // The tier-era body shape is still understood, and still writes nothing.
  assert.equal((await set({ session: 'c', tier: 'ultrafast' })).status, 200)
  assert.equal((await set({ session: 'a' })).status, 200)
  assert.equal(editor.writes.length, 0, 'a preset switch must not write the config')

  // The profile-level default is a preference, so it does write — once.
  const chosen = await postJson(`${origin}/__openrouter-plus/tier/default`, { preset: 'flex' })
  assert.equal(chosen.status, 200)
  assert.equal((await chosen.json()).default, 'flex')
  assert.equal(editor.writes.length, 1)
  assert.equal(editor.writes[0].next.defaultPreset, 'flex')
  assert.equal(editor.writes[0].next.sessionPresets, undefined, 'the memory table is never persisted')

  // A tier-era default is read forward rather than rejected.
  const legacy = await postJson(`${origin}/__openrouter-plus/tier/default`, { tier: 'default' })
  assert.equal(legacy.status, 200)
  assert.equal((await legacy.json()).default, 'standard', '`default` is the standard tier, not the profile default')

  const refused = await postJson(`${origin}/__openrouter-plus/tier/default`, { preset: 'turbo' })
  assert.equal(refused.status, 400)
  assert.equal(editor.writes.length, 2, 'a refused default writes nothing')

  // Clearing the default is a legitimate write: pass-through is the answer, not null.
  const cleared = await postJson(`${origin}/__openrouter-plus/tier/default`, {})
  assert.equal(cleared.status, 200)
  assert.equal((await cleared.json()).default, 'none')
  assert.equal(editor.writes.length, 3)
  assert.equal(editor.writes[2].next.defaultPreset, 'none')

  await dispose()
})

test('a saved tier default survives reload and routes new Sessions without overriding their choices', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  const bodies = []
  const upstream = http.createServer(async (req, res) => {
    bodies.push(JSON.parse((await readRequestBody(req)).toString('utf8')))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => {
    upstream.closeAllConnections?.()
    upstream.close(() => resolve(undefined))
  }))

  const editor = createFakeEditor([ownRow({
    host: '127.0.0.1', port, portFallback: false,
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
  })])
  const first = createFakeContext({ configEditor: editor })
  let firstStopped = false
  t.after(async () => { if (!firstStopped) await first.dispose() })
  apply(first.ctx, editor.rows[0].entry.options.config)
  const origin = `http://127.0.0.1:${port}`
  const ready = () => waitFor(async () => {
    try { return (await fetch(`${origin}/__openrouter-plus/health`)).ok } catch { return false }
  })
  await ready()
  assert.equal((await postJson(`${origin}/__openrouter-plus/tier`, { session: 'old', preset: 'flex' })).status, 200)
  const saved = await postJson(`${origin}/__openrouter-plus/tier/default`, { preset: 'priority' })
  assert.equal(saved.status, 200)
  assert.equal((await saved.json()).default, 'priority')
  assert.equal(editor.writes.length, 1)
  assert.equal(editor.writes[0].entry, editor.rows[0].entry)
  assert.equal(editor.rows[0].entry.options.config.defaultPreset, 'priority')
  await first.dispose()
  firstStopped = true

  // Re-apply the exact row written by the editor, as the loader does on reload.
  const reloaded = createFakeContext({ configEditor: editor })
  t.after(reloaded.dispose)
  apply(reloaded.ctx, editor.rows[0].entry.options.config)
  await ready()
  const tier = async (session) => (await fetch(`${origin}/__openrouter-plus/tier?session=${session}`)).json()
  const fresh = await tier('new')
  assert.equal(fresh.default, 'priority')
  assert.equal(fresh.preset, 'priority')
  assert.equal(fresh.chosen, null)
  assert.deepEqual(fresh.wire, { serviceTier: 'priority', sort: null, variant: null })
  assert.equal((await tier('old')).chosen, null, 'per-Session choices do not survive reload')
  assert.equal((await (await fetch(`${origin}/__openrouter-plus/targets`)).json()).tier.default, 'priority')

  const chat = (session) => fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session-id': session },
    body: JSON.stringify({ model: 'example/model', messages: [] }),
  })
  assert.equal((await chat('new')).status, 200)
  assert.equal(bodies[0].service_tier, 'priority')
  assert.equal((await postJson(`${origin}/__openrouter-plus/tier`, { session: 'chosen', preset: 'flex' })).status, 200)
  assert.equal((await chat('chosen')).status, 200)
  assert.equal(bodies[1].service_tier, 'flex')
  assert.equal((await chat('another-new')).status, 200)
  assert.equal(bodies[2].service_tier, 'priority')
  assert.equal((await tier('chosen')).chosen, 'flex')
  assert.equal((await tier('another-new')).chosen, null)
  assert.equal(editor.writes.length, 1, 'Session overrides do not write the profile')
})

test('lists live models and adds only the ones the caller picks', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()

  /* A stand-in OpenRouter: a live listing carrying two models the bundled pi-ai
     snapshot does not describe, plus one batch endpoint that must never be offered. */
  const upstream = http.createServer((req, res) => {
    if (req.url !== '/v1/models') {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":"not found"}')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      data: [
        {
          id: 'moonshotai/kimi-k3.1-pro',
          name: 'MoonshotAI: Kimi K3.1 Pro',
          context_length: 1048576,
          architecture: { input_modalities: ['text', 'image', 'audio', 'video'] },
          top_provider: { context_length: 1048576, max_completion_tokens: 943718 },
        },
        {
          id: 'openai/gpt-6.1-terra',
          name: 'OpenAI: GPT 6.1 Terra',
          context_length: 400000,
          top_provider: { max_completion_tokens: 128000 },
        },
        { id: 'openai/gpt-6.1-terra:batch', name: 'OpenAI: GPT 6.1 Terra (batch)' },
      ],
    }))
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))

  const declared = { id: 'deepseek/deepseek-v4-flash-0731', name: 'Kept exactly as written' }
  const editor = createFakeEditor([
    ownRow({ host: '127.0.0.1', port, reasoningEfforts: { off: null, low: 'low', medium: 'medium', high: 'high', max: 'max' } }),
    piAiRow({
      openrouter: {
        api: 'openai-completions',
        baseURL: `http://127.0.0.1:${upstreamPort}/v1`,
        models: [declared],
      },
    }),
  ])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  // Cleanup is registered before anything can throw: a leaked listener keeps the
  // test runner's event loop alive and turns one failed assertion into a timeout.
  t.after(async () => {
    await new Promise((resolve) => upstream.close(() => resolve(undefined)))
    await dispose()
  })
  /* A new model has no capability by inheritance, so the profile's fallback map is
     what gives it an effort selector; without one it stays unresolved (and that is
     the correct behaviour, which `reasoningEfforts: false` also exercises). */
  apply(ctx, {
    port,
    portFallback: false,
    reasoningEfforts: { off: null, low: 'low', medium: 'medium', high: 'high', max: 'max' },
  })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  /* The picker's read: the whole live catalogue, marked with what the route has. */
  const catalogue = await (await fetch(`${origin}/__openrouter-plus/models?route=openrouter`)).json()
  assert.equal(catalogue.ok, true)
  assert.equal(catalogue.source, 'route', 'an unrouted row answers with its own baseURL')
  assert.equal(catalogue.live.count, 2, 'the batch endpoint is not a chat model')
  assert.equal(catalogue.live.skipped, 1)
  assert.deepEqual(
    catalogue.models.map((model) => [model.id, model.inRoute]),
    [['moonshotai/kimi-k3.1-pro', false], ['openai/gpt-6.1-terra', false]],
  )
  /* The live entry declares audio and video. Neither can be written to a route, so only image
     survives: a surviving "audio" rejected every save of the whole list (issue #11). */
  assert.deepEqual(catalogue.models[0].input, ['image'])
  assert.equal(editor.writes.length, 0, 'reading the catalogue writes nothing')

  /* An unknown route is a client error, not a 500. */
  assert.equal((await fetch(`${origin}/__openrouter-plus/models?route=openrouter-x`)).status, 400)
  /* The guard header is required on the write. */
  assert.equal((await fetch(`${origin}/__openrouter-plus/models/add`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ route: 'openrouter', models: ['openai/gpt-6.1-terra'] }),
  })).status, 403)
  /* An empty selection is refused rather than treated as "everything". */
  const empty = await postJson(`${origin}/__openrouter-plus/models/add`, {
    route: 'openrouter',
    models: [],
  })
  const emptyBody = await empty.json()
  assert.equal(empty.status, 400, JSON.stringify(emptyBody))

  /* Pick exactly one, and leave the other alone. */
  const added = await postJson(`${origin}/__openrouter-plus/models/add`, {
    route: 'openrouter',
    models: ['openai/gpt-6.1-terra'],
  })
  assert.equal(added.status, 200)
  const result = await added.json()
  assert.equal(result.ok, true)
  assert.equal(result.upstream, `http://127.0.0.1:${upstreamPort}/v1`)
  assert.deepEqual(result.added, ['openai/gpt-6.1-terra'])
  assert.equal(result.total, 2)

  const row = editor.rows.find((candidate) => candidate.entry?.options?.id === 'llm-pi-ai')
  const models = row.entry.options.config.providers.openrouter.models
  assert.equal(models.length, 2)
  /* The hand-written entry is byte-identical and still first: additions append. */
  assert.deepEqual(models[0], declared)
  assert.deepEqual(models.map((model) => model.id), ['deepseek/deepseek-v4-flash-0731', 'openai/gpt-6.1-terra'])
  /* The route gains the protocol its new model needs: `llm-pi-ai` reads the route's
     `api`, never the entry's, and `openrouter`'s catalog spans two protocols so no
     shared value can be inherited. Without this the write is rejected. */
  assert.equal(row.entry.options.config.providers.openrouter.api, 'openai-completions')
  /* A new model also gets an effort selector, or it materialises as reasoning: false. */
  const grown = models.find((model) => model.id === 'openai/gpt-6.1-terra')
  assert.deepEqual(Object.keys(grown.reasoningEfforts || {}), ['off', 'low', 'medium', 'high', 'max'])
  /* The unselected live model was not added, and no batch endpoint ever is. */
  assert.equal(models.some((model) => model.id === 'moonshotai/kimi-k3.1-pro'), false)
  assert.equal(models.some((model) => model.id.endsWith(':batch')), false)

  /* Adding the same id again is a no-op, not a duplicate. */
  const again = await (await postJson(`${origin}/__openrouter-plus/models/add`, {
    route: 'openrouter',
    models: ['openai/gpt-6.1-terra'],
  })).json()
  assert.deepEqual(again.added, [])
  assert.deepEqual(again.already, ['openai/gpt-6.1-terra'])
  assert.equal(editor.rows.find((c) => c.entry?.options?.id === 'llm-pi-ai')
    .entry.options.config.providers.openrouter.models.length, 2)

  /* The model whose listing declares audio and video is written with only the modality DSH can
     represent: a persisted "audio" rejected the whole list, which is issue #11. */
  const withAudio = await postJson(`${origin}/__openrouter-plus/models/add`, {
    route: 'openrouter',
    models: ['moonshotai/kimi-k3.1-pro'],
  })
  assert.equal(withAudio.status, 200)
  assert.deepEqual((await withAudio.json()).added, ['moonshotai/kimi-k3.1-pro'])
  const persisted = editor.rows.find((c) => c.entry?.options?.id === 'llm-pi-ai')
    .entry.options.config.providers.openrouter.models
  assert.equal(persisted.length, 3)
  const kimi = persisted.find((model) => model.id === 'moonshotai/kimi-k3.1-pro')
  assert.deepEqual(kimi.input, ['image'])
  /* The hand-written entry is still byte-identical after three writes. */
  assert.deepEqual(persisted[0], declared)
})


test('an add steps out of the HMR transaction before writing', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'a/one', name: 'A One', context_length: 1024 }] }))
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))

  const editor = createFakeEditor([
    ownRow({ host: '127.0.0.1', port }),
    piAiRow({ openrouter: { baseURL: `http://127.0.0.1:${upstreamPort}/v1`, models: [] } }),
  ])
  /* A Loader that refuses a nested transaction: `configEditor.edit` serialises through
     HMR, and a listener that inherited the activation async context looks nested. */
  let exits = 0
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  const realGet = ctx.get
  ctx.get = (name) => (name === 'hmr'
    ? { executing: { exit: (op) => { exits += 1; return op() } } }
    : editor !== undefined && name === 'configEditor' ? editor : realGet(name))

  t.after(async () => {
    await new Promise((resolve) => upstream.close(() => resolve(undefined)))
    await dispose()
  })
  apply(ctx, { port, portFallback: false })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const response = await postJson(`${origin}/__openrouter-plus/models/add`, {
    route: 'openrouter',
    models: ['a/one'],
  })
  assert.equal(response.status, 200)
  assert.ok(exits > 0, 'the write left the loader transaction before editing config')
})

// ---- precision floor ------------------------------------------------------

test('a precision floor is config, and the Session table is bounded and typo-proof', () => {
  // Absent means `any`: the profile behaves exactly as it did before the feature.
  const defaults = normalizeConfig(undefined)
  assert.deepEqual(defaults.precisionFloor, { floor: 'any', includeUnknown: false, allow: null })
  assert.deepEqual(defaults.sessionPrecisions, {})

  // A bare string is the whole setting (it is what the patched row ships), and the
  // middle floors admit `unknown` by default.
  const bare = normalizeConfig({ precisionFloor: 'eight-bit-up' })
  assert.deepEqual(bare.precisionFloor, {
    floor: 'eight-bit-up',
    includeUnknown: true,
    allow: ['int8', 'fp8', 'mxfp8', 'fp16', 'bf16', 'fp32', 'unknown'],
  })
  // The boxed form can turn the flag off, and `full-width` starts there anyway.
  assert.deepEqual(normalizeConfig({ precisionFloor: { floor: 'no-four-bit', includeUnknown: false } }).precisionFloor.allow, [
    'int8',
    'fp6',
    'fp8',
    'mxfp8',
    'fp16',
    'bf16',
    'fp32',
  ])
  assert.deepEqual(normalizeConfig({ precisionFloor: 'full-width' }).precisionFloor.allow, ['fp16', 'bf16', 'fp32'])
  // A misspelled floor degrades to `any` rather than refusing to boot the relay.
  assert.equal(normalizeConfig({ precisionFloor: 'turbo' }).precisionFloor.floor, 'any')

  // The per-Session table mirrors the preset table: objects with a stamp, a bare string
  // accepted, an unknown floor dropped (a typo must not silently disable the floor) and
  // `any` kept (opting out of a stricter default is a real choice).
  const table = normalizeConfig({
    sessionPrecisions: {
      chosen: { floor: 'Full-Width', includeUnknown: true, at: 20 },
      bare: 'no-four-bit',
      optedOut: { floor: 'any', at: 10 },
      typo: { floor: 'turbo', at: 30 },
      '': { floor: 'fp16', at: 40 },
    },
  })
  assert.deepEqual(table.sessionPrecisions.chosen, { floor: 'full-width', includeUnknown: true })
  assert.deepEqual(table.sessionPrecisions.bare, { floor: 'no-four-bit', includeUnknown: true })
  assert.deepEqual(table.sessionPrecisions.optedOut, { floor: 'any', includeUnknown: false })
  assert.equal('typo' in table.sessionPrecisions, false)
  assert.equal('' in table.sessionPrecisions, false)
  assert.equal(table.sessionPrecisionStamp.chosen, 20)

  // Bounded: the oldest choices are dropped past 200, so a long-lived Host cannot grow
  // a row for every Session it ever ran.
  const many = {}
  for (let index = 0; index < 205; index += 1) many[`s-${index}`] = { floor: 'eight-bit-up', at: index }
  const bounded = normalizeSessionPrecisions(many)
  assert.equal(Object.keys(bounded.precisions).length, 200)
  assert.equal('s-0' in bounded.precisions, false, 'the oldest choice is the one dropped')
  assert.equal('s-204' in bounded.precisions, true)
  assert.deepEqual(normalizeSessionPrecisions(null), { precisions: {}, stamp: {} })
})

test('the precision control API reports, sets and persists the floor', async (t) => {
  const port = await freePort()
  const editor = createFakeEditor([ownRow({ host: '127.0.0.1', port })])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  t.after(dispose)
  apply(ctx, { port, portFallback: false })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const precisionUrl = `${origin}/__openrouter-plus/precision`

  // 1. The default read. `allow: null` is the wire answer for "sends nothing", and
  //    `inherited` is how the chip tells a choice from an inheritance.
  const fresh = await (await fetch(`${precisionUrl}?session=s1`)).json()
  assert.equal(fresh.ok, true)
  assert.deepEqual(fresh.precision, { floor: 'any', includeUnknown: false, allow: null })
  assert.equal(fresh.inherited, true)
  assert.equal(fresh.source, 'default')
  assert.equal(fresh.chosen, null)
  assert.deepEqual(fresh.floors, ['any', 'no-four-bit', 'eight-bit-up', 'full-width'])

  // /status carries the default and the bypass counter the page shows.
  const status = await (await fetch(`${origin}/__openrouter-plus/status`)).json()
  assert.deepEqual(status.precision.default, { floor: 'any', includeUnknown: false, allow: null })
  assert.deepEqual(status.precision.floorBypassed, { count: 0, byModel: [] })

  // 2. Every write carries the guard header, like every other control POST.
  assert.equal((await fetch(precisionUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session: 's1', precision: { floor: 'eight-bit-up' } }),
  })).status, 403)

  // 3. A Session's floor is memory only: no config write, and it composes with any tier.
  const chosen = await postJson(precisionUrl, { session: 's1', precision: { floor: 'eight-bit-up' } })
  assert.equal(chosen.status, 200)
  const chosenBody = await chosen.json()
  assert.deepEqual(chosenBody.precision, {
    floor: 'eight-bit-up',
    includeUnknown: true,
    allow: ['int8', 'fp8', 'mxfp8', 'fp16', 'bf16', 'fp32', 'unknown'],
  })
  assert.equal(chosenBody.inherited, false)
  assert.equal(chosenBody.source, 'session')
  assert.deepEqual(chosenBody.chosen, { floor: 'eight-bit-up', includeUnknown: true })
  assert.equal(editor.writes.length, 0, 'a floor switch must not write the config')

  const readBack = await (await fetch(`${precisionUrl}?session=s1`)).json()
  assert.equal(readBack.precision.floor, 'eight-bit-up')
  assert.equal(readBack.inherited, false)
  // Another Session is untouched and still inherits.
  assert.equal((await (await fetch(`${precisionUrl}?session=s2`)).json()).inherited, true)
  assert.equal(editor.writes.length, 0)

  // A bare floor id is accepted too, because a curl is not the picker.
  const bare = await postJson(precisionUrl, { session: 's1', precision: 'full-width' })
  assert.equal(bare.status, 200)
  assert.equal((await bare.json()).precision.floor, 'full-width')

  // 4. Refusals are client errors and write nothing: a typo must not become `any`.
  for (const body of [
    { session: 's1', precision: { floor: 'turbo' } },
    { session: 's1', precision: { floor: 'full-width', includeUnknown: 'yes' } },
    { session: 's1', precision: { includeUnknown: true } },
    { precision: { floor: 'full-width' } },
    { session: 'x'.repeat(129), precision: { floor: 'full-width' } },
  ]) {
    assert.equal((await postJson(precisionUrl, body)).status, 400, `${JSON.stringify(body)} is a bad request`)
  }
  assert.equal(editor.writes.length, 0)

  // 5. An absent/null precision clears the choice and hands the Session back.
  const cleared = await (await postJson(precisionUrl, { session: 's1' })).json()
  assert.equal(cleared.inherited, true)
  assert.equal(cleared.source, 'default')
  assert.deepEqual(cleared.precision, { floor: 'any', includeUnknown: false, allow: null })

  // `any` is a real choice, not a clear: it must survive as `chosen`.
  assert.equal((await postJson(precisionUrl, { session: 's1', precision: 'any' })).status, 200)
  const optedOut = await (await fetch(`${precisionUrl}?session=s1`)).json()
  assert.equal(optedOut.inherited, false)
  assert.deepEqual(optedOut.chosen, { floor: 'any', includeUnknown: false })

  // 6. The profile default is a preference, so it is the one precision write that
  //    lands on the plugin's own row — the same path `/tier/default` takes.
  const defaulted = await postJson(`${origin}/__openrouter-plus/precision/default`, {
    precision: { floor: 'no-four-bit' },
  })
  assert.equal(defaulted.status, 200)
  const defaultBody = await defaulted.json()
  assert.equal(defaultBody.default.floor, 'no-four-bit')
  assert.equal(defaultBody.default.allow.includes('unknown'), true)
  assert.equal(editor.writes.length, 1)
  assert.equal(editor.writes[0].entry, editor.rows[0].entry, 'the plugin row is the only row written')
  assert.deepEqual(editor.writes[0].next.precisionFloor, { floor: 'no-four-bit', includeUnknown: true })
  // The next boot reads it back as the normalised shape.
  assert.deepEqual(normalizeConfig(editor.writes[0].next).precisionFloor, defaultBody.default)

  // The same preference rides `/targets` beside the preset, so the settings page reads
  // both defaults in the answer it already loads instead of a second request for one.
  // (The fake editor does not re-apply this plugin's row the way the Loader would, so the
  // live default is read in the boot test below rather than here.)
  const targetsAfter = await (await fetch(`${origin}/__openrouter-plus/targets`)).json()
  assert.deepEqual(targetsAfter.precision.floors, ['any', 'no-four-bit', 'eight-bit-up', 'full-width'])

  const refused = await postJson(`${origin}/__openrouter-plus/precision/default`, { precision: { floor: 'turbo' } })
  assert.equal(refused.status, 400)
  assert.equal(editor.writes.length, 1, 'a refused default writes nothing')

  // Clearing the default is a legitimate write: `any` is the answer, not null.
  const reset = await postJson(`${origin}/__openrouter-plus/precision/default`, {})
  assert.equal(reset.status, 200)
  assert.equal((await reset.json()).default.floor, 'any')
  assert.equal(editor.writes.length, 2)
  assert.deepEqual(editor.writes[1].next.precisionFloor, { floor: 'any', includeUnknown: false })
})

test('the settings page reads both profile defaults from /targets', async (t) => {
  const port = await freePort()
  const editor = createFakeEditor([ownRow({})])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  t.after(dispose)
  apply(ctx, {
    host: '127.0.0.1',
    port,
    portFallback: false,
    defaultPreset: 'cheapest',
    precisionFloor: { floor: 'eight-bit-up', includeUnknown: false },
  })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  /* One answer carries both preferences, because they are the two things the page lets an
     operator decide for Sessions that have not chosen yet. The precision side is the whole
     point: without it the page could only offer `any` and the floor stayed hand-edited
     config for every new conversation. */
  const targets = await (await fetch(`${origin}/__openrouter-plus/targets`)).json()
  assert.equal(targets.tier.default, 'cheapest')
  assert.equal(targets.tier.presets.includes('cheapest'), true)
  assert.deepEqual(targets.precision, {
    default: {
      floor: 'eight-bit-up',
      includeUnknown: false,
      allow: ['int8', 'fp8', 'mxfp8', 'fp16', 'bf16', 'fp32'],
    },
    floors: ['any', 'no-four-bit', 'eight-bit-up', 'full-width'],
  })
})

test('the floor is only sent once a model is known to have an endpoint above it', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()

  /* A stand-in OpenRouter. The listings carry the real distribution: V3.2 has fp8 and
     fp4 providers, `tiny/fp4-only` has nothing above four bit, and `ghost/model` is a
     name the endpoint API does not know. */
  const fixtures = {
    'deepseek/deepseek-v3.2': endpointListing(['fp8', 'fp8', 'fp8', 'fp8', 'fp4', 'unknown', 'unknown', 'unknown', 'unknown']),
    'tiny/fp4-only': endpointListing(['fp4', 'int4']),
  }
  /** @type {string[]} */
  const endpointHits = []
  /** @type {Array<Record<string, any>>} */
  const bodies = []
  const upstream = http.createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/v1/models/') && url.endsWith('/endpoints')) {
      const model = url.slice('/v1/models/'.length, -'/endpoints'.length)
      endpointHits.push(model)
      const payload = fixtures[model]
      res.writeHead(payload === undefined ? 404 : 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload ?? { error: 'not found' }))
      return
    }
    bodies.push(JSON.parse((await readRequestBody(req)).toString('utf8')))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))

  const { ctx, logs, dispose } = createFakeContext()
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
    await dispose()
  })

  apply(ctx, {
    port,
    portFallback: false,
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    precisionFloor: 'eight-bit-up',
  })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const chat = (model, session = 'sess-1') => fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session-id': session },
    body: JSON.stringify({ model, messages: [] }),
  })
  const status = async () => (await fetch(`${origin}/__openrouter-plus/status`)).json()

  // 1. Cold: the listing has never been read, so the floor is withheld, the request goes
  //    out exactly as written, and the cache warms behind it. The read is never awaited.
  const cold = await chat('deepseek/deepseek-v3.2')
  assert.equal(cold.status, 200)
  assert.equal(cold.headers.get('x-oorp-precision'), 'bypass')
  assert.equal('provider' in bodies[0], false, 'a floor that was not admitted is never sent')
  await waitFor(() => endpointHits.includes('deepseek/deepseek-v3.2'))

  // The bypass is counted per model and exposed on /status, so a floor that is not
  // being honoured shows up instead of quietly doing nothing.
  const coldStatus = await status()
  assert.equal(coldStatus.precision.default.floor, 'eight-bit-up')
  assert.equal(coldStatus.precision.floorBypassed.count, 1)
  assert.deepEqual(coldStatus.precision.floorBypassed.byModel, [{ model: 'deepseek/deepseek-v3.2', count: 1 }])
  // A cold bypass is logged once per model per TTL, so the unfiltered request is
  // visible in the log and not only in a counter nobody reads.
  assert.equal(
    logs.filter((line) => line.includes('precision floor withheld while the endpoint listing is read')).length,
    1,
  )

  // 2. Warm: the same model now carries the include list, and it is the only new field.
  const warm = await chat('deepseek/deepseek-v3.2')
  assert.equal(warm.headers.get('x-oorp-precision'), 'eight-bit-up')
  assert.deepEqual(bodies[1], {
    model: 'deepseek/deepseek-v3.2',
    messages: [],
    provider: { quantizations: coldStatus.precision.default.allow },
  })
  assert.equal((await status()).precision.floorBypassed.count, 1, 'an enforced floor is not a bypass')
  assert.equal(
    endpointHits.filter((model) => model === 'deepseek/deepseek-v3.2').length,
    1,
    'one public read per model per TTL, not one per request',
  )

  // 3. Every endpoint below the floor: the turn still completes, unfiltered and counted.
  assert.equal((await chat('tiny/fp4-only')).headers.get('x-oorp-precision'), 'bypass')
  await waitFor(() => endpointHits.includes('tiny/fp4-only'))
  const below = await chat('tiny/fp4-only')
  assert.equal(below.status, 200)
  assert.equal(below.headers.get('x-oorp-precision'), 'bypass')
  assert.equal('provider' in bodies[3], false, 'sending that list would exclude every provider')
  const belowStatus = await status()
  assert.equal(belowStatus.precision.floorBypassed.count, 3)
  assert.deepEqual(
    belowStatus.precision.floorBypassed.byModel.find((row) => row.model === 'tiny/fp4-only'),
    { model: 'tiny/fp4-only', count: 2 },
  )

  // 4. A model with no listing is remembered as unknown for the TTL, so two requests
  //    are one read — a 404 must not become a fetch per turn.
  assert.equal((await chat('ghost/model')).status, 200)
  await waitFor(() => endpointHits.includes('ghost/model'))
  assert.equal((await chat('ghost/model')).status, 200)
  assert.equal(endpointHits.filter((model) => model === 'ghost/model').length, 1)
  assert.ok(
    logs.some((line) => line.includes('could not read the endpoint listing')),
    'the failure is logged instead of being swallowed',
  )
  assert.equal('provider' in bodies[5], false)
})

test('an `any` floor reads no listings and leaves the request body byte-identical', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()

  /** @type {string[]} */
  const endpointHits = []
  /** @type {string[]} */
  const bodies = []
  const upstream = http.createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (url.includes('/endpoints')) {
      endpointHits.push(url)
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{"error":"not found"}')
      return
    }
    bodies.push((await readRequestBody(req)).toString('utf8'))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))

  const { ctx, dispose } = createFakeContext()
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
    await dispose()
  })

  // No precisionFloor key at all: the pre-feature profile.
  apply(ctx, { port, portFallback: false, upstream: `http://127.0.0.1:${upstreamPort}/v1` })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const send = (model) => fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session-id': 'sess-1' },
    body: JSON.stringify({ model, messages: [] }),
  })

  const response = await send('deepseek/deepseek-v3.2')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-oorp-precision'), 'any')
  assert.equal((await send('openai/gpt-4o')).status, 200)
  // Give any stray background read time to show up, then prove there was none.
  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.deepEqual(endpointHits, [], '`any` must not cost a single public read')
  assert.deepEqual(bodies, [
    JSON.stringify({ model: 'deepseek/deepseek-v3.2', messages: [] }),
    JSON.stringify({ model: 'openai/gpt-4o', messages: [] }),
  ], 'the body is exactly what the client wrote')

  const status = await (await fetch(`${origin}/__openrouter-plus/status`)).json()
  assert.deepEqual(status.precision.default, { floor: 'any', includeUnknown: false, allow: null })
  assert.deepEqual(status.precision.floorBypassed, { count: 0, byModel: [] })
})

test('the provider control API lists endpoints, pins one, and the relay routes only to it', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()

  /** A stand-in OpenRouter listing: one standard endpoint, one priority, one it will not route. */
  const listing = {
    data: {
      endpoints: [
        {
          provider_name: 'Relace', tag: 'relace/fp4', quantization: 'fp4', service_tier: null,
          pricing: { prompt: '0.000000035', completion: '0.0000005', input_cache_read: '0.000000005', discount: 0 },
          context_length: 1048576, max_completion_tokens: 943718,
          uptime_last_1d: 100, uptime_last_30m: 100, uptime_last_5m: 100, status: 0,
          supported_parameters: ['tools', 'reasoning'],
        },
        {
          provider_name: 'DeepInfra', tag: 'deepinfra/fp8/priority', quantization: 'fp8', service_tier: 'priority',
          pricing: { prompt: '0.000000147', completion: '0.000000441', discount: 0.51 },
          uptime_last_1d: 100, status: 0,
        },
        {
          // A negative status is a health code, not a routing verdict; uptime decides.
          provider_name: 'Decart', tag: 'decart', quantization: 'fp16', status: -5,
          uptime_last_1d: 99.5,
          pricing: { prompt: '0.000000123', completion: '0.000000492' },
        },
        {
          provider_name: 'Idle', tag: 'idle/fp8', quantization: 'fp8', status: 0,
          uptime_last_1d: 0, uptime_last_5m: 0,
          pricing: { prompt: '0.000000001', completion: '0.000000001' },
        },
      ],
    },
  }

  /** @type {string[]} */
  const listingHits = []
  /** @type {Array<Record<string, any>>} */
  const bodies = []
  const upstream = http.createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/v1/models/') && url.endsWith('/endpoints')) {
      const model = url.slice('/v1/models/'.length, -'/endpoints'.length)
      listingHits.push(model)
      res.writeHead(model === 'deepseek/deepseek-v3.2' ? 200 : 404, { 'content-type': 'application/json' })
      res.end(JSON.stringify(model === 'deepseek/deepseek-v3.2' ? listing : { error: 'not found' }))
      return
    }
    bodies.push(JSON.parse((await readRequestBody(req)).toString('utf8')))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))

  const editor = createFakeEditor([ownRow({ host: '127.0.0.1', port })])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
    await dispose()
  })

  apply(ctx, {
    port,
    portFallback: false,
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
  })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const providersUrl = `${origin}/__openrouter-plus/providers`
  const providerUrl = `${origin}/__openrouter-plus/provider`
  const chat = (session, body = { model: 'deepseek/deepseek-v3.2', messages: [] }) => fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session-id': session },
    body: JSON.stringify(body),
  })

  // 1. A model id is required: every pinnable model is `<author>/<slug>`.
  assert.equal((await fetch(providersUrl)).status, 400)
  assert.equal((await fetch(`${providersUrl}?model=noslug`)).status, 400)

  // 2. The listing: rows, normalised prices, and the Host's group order.
  const listed = await (await fetch(`${providersUrl}?model=deepseek/deepseek-v3.2`)).json()
  assert.equal(listed.ok, true)
  assert.equal(listed.cached, false)
  assert.deepEqual(listed.groups.map((group) => group.id), ['standard', 'priority', 'unavailable'])
  const relace = listed.providers.find((provider) => provider.tag === 'relace/fp4')
  assert.equal(relace.inputPrice, 0.035, 'per-token strings leave as dollars per million')
  assert.equal(relace.name, 'Relace')
  assert.equal(relace.tier, 'standard')
  assert.equal(relace.precision, 'fp4')
  // Status is carried but never read as availability: a negative code with 99.5% uptime is
  // a live endpoint (the real DeepSeek V4.1 Flash listing reports -5 on the provider that
  // carries a third of its traffic). Only a zeroed uptime quiets a row.
  assert.equal(listed.providers.find((provider) => provider.tag === 'decart').available, true)
  assert.equal(listed.providers.find((provider) => provider.tag === 'decart').status, -5)
  assert.equal(listed.providers.find((provider) => provider.tag === 'idle/fp8').available, false)

  // The second read is cached, and the listing was fetched once for the whole test —
  // the admission cache is seeded from the same read, which is what lets a pin take
  // effect on the very next request instead of costing a second public GET.
  const again = await (await fetch(`${providersUrl}?model=deepseek/deepseek-v3.2`)).json()
  assert.equal(again.cached, true)
  assert.equal(listingHits.length, 1)

  // 3. Nothing is pinned until a Session says so.
  const fresh = await (await fetch(`${providerUrl}?session=sess-1`)).json()
  assert.equal(fresh.provider, null)
  assert.equal(fresh.chosen, null)

  // 4. Every write carries the guard header, like every other control POST.
  assert.equal((await fetch(providerUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session: 'sess-1', provider: 'relace/fp4' }),
  })).status, 403)

  // 5. Pinning one endpoint: memory only, and the record carries the display facts so the
  //    chip can paint "Relace · fp4" without reading the listing again.
  const pinned = await postJson(providerUrl, {
    session: 'sess-1',
    provider: 'relace/fp4',
    model: 'deepseek/deepseek-v3.2',
  })
  assert.equal(pinned.status, 200)
  const pinnedBody = await pinned.json()
  assert.deepEqual(pinnedBody.provider, { tag: 'relace/fp4', name: 'Relace', tier: 'standard', precision: 'fp4' })
  assert.equal(pinnedBody.available, true)
  assert.equal(editor.writes.length, 0, 'a pin must not write the config')

  const readBack = await (await fetch(`${providerUrl}?session=sess-1`)).json()
  assert.deepEqual(readBack.provider, pinnedBody.provider)
  assert.equal(readBack.chosen, 'relace/fp4')
  // Another Session is untouched.
  assert.equal((await (await fetch(`${providerUrl}?session=sess-2`)).json()).provider, null)

  // 6. The very next request is already pinned: `only` + `allow_fallbacks: false`, and the
  //    Session's preset tier is gone rather than left to contradict the endpoint.
  const routed = await chat('sess-1')
  assert.equal(routed.status, 200)
  assert.equal(routed.headers.get('x-oorp-pin'), 'relace/fp4')
  assert.deepEqual(bodies[0].provider, { only: ['relace/fp4'], allow_fallbacks: false })
  assert.equal('service_tier' in bodies[0], false, 'the pinned endpoint is already in a tier')

  // 7. A slug this model does not list is refused while the operator can still see the
  //    list, rather than stored and silently withheld later.
  assert.equal((await postJson(providerUrl, {
    session: 'sess-1',
    provider: 'nope/fp8',
    model: 'deepseek/deepseek-v3.2',
  })).status, 404)

  // 8. Clearing the pin hands the Session back to its preset: no provider block at all.
  const cleared = await postJson(providerUrl, { session: 'sess-1', provider: null })
  assert.equal(cleared.status, 200)
  assert.equal((await cleared.json()).provider, null)
  const unpinned = await chat('sess-1')
  assert.equal(unpinned.headers.get('x-oorp-pin'), 'none')
  assert.equal('provider' in bodies[1], false)

  // 9. A Session's pin is not written to the profile, ever.
  assert.equal(editor.writes.length, 0)
})

test('a keyed request warms the listing with speed, and an anonymous read cannot undo it', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()

  const model = 'deepseek/deepseek-v4.1-flash-1017'
  /** The same two endpoints read with and without a key: only the speed fields differ. */
  const listingFor = (authed) => ({
    data: {
      endpoints: [
        {
          provider_name: 'Relace', tag: 'relace/fp4', quantization: 'fp4', status: 0,
          pricing: { prompt: '0.000000035', completion: '0.0000005' },
          uptime_last_1d: 100,
          latency_last_30m: authed ? { p50: 498, p75: 900, p90: 1438, p99: 3000 } : null,
          throughput_last_30m: authed ? { p50: 134, p75: 100, p90: 58, p99: 20 } : null,
        },
        {
          provider_name: 'Wafer', tag: 'wafer/us', quantization: 'mxfp4', status: 0,
          pricing: { prompt: '0.000000038', completion: '0.0000005' },
          uptime_last_1d: 100,
          latency_last_30m: authed ? { p50: 274.5, p90: 701.8 } : null,
          throughput_last_30m: authed ? { p50: 169, p90: 94 } : null,
        },
      ],
    },
  })

  /** Every listing read the Host paid for, and whether it carried the caller's key. */
  const listingHits = []
  const upstream = http.createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/v1/models/') && url.endsWith('/endpoints')) {
      const authed = typeof req.headers.authorization === 'string'
      listingHits.push({
        model: url.slice('/v1/models/'.length, -'/endpoints'.length),
        authed,
        authorization: req.headers.authorization ?? null,
      })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(listingFor(authed)))
      return
    }
    await readRequestBody(req)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))

  const { ctx, logs, dispose } = createFakeContext()
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
    await dispose()
  })
  apply(ctx, { port, portFallback: false, upstream: `http://127.0.0.1:${upstreamPort}/v1` })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const providersUrl = `${origin}/__openrouter-plus/providers?model=${model}`
  const chat = (headers, body) => fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })

  // 1. The menu's own read is keyless, and that is all a keyless read can report: both
  //    speed fields come back null on every row, so there is nothing for a row to print.
  const anonymous = await (await fetch(providersUrl)).json()
  assert.equal(
    anonymous.providers.every((provider) => provider.latency === null && provider.throughput === null),
    true,
  )
  assert.equal(listingHits.length, 1)
  assert.equal(listingHits[0].authed, false)

  // 2. A keyed request is the one moment the speed can be read: the relay hands over the
  //    model and the caller's own Authorization, and the Host stores the rows — never the
  //    key — for whichever menu opens next.
  const routed = await chat({ authorization: 'Bearer sk-not-a-real-key' }, { model: `${model}:floor`, messages: [] })
  assert.equal(routed.status, 200)

  const warmed = await waitFor(async () => {
    const payload = await (await fetch(providersUrl)).json()
    return payload.providers.some((provider) => provider.latency !== null) ? payload : null
  })
  assert.equal(warmed.cached, true, 'the menu answers from the warmed entry')
  assert.equal(listingHits.length, 2, 'exactly one warm read')
  assert.equal(listingHits[1].authed, true)
  assert.equal(listingHits[1].authorization, 'Bearer sk-not-a-real-key', "the caller's own header, verbatim")
  assert.equal(listingHits[1].model, model, 'the model without the relay-owned variant suffix')
  const relace = warmed.providers.find((provider) => provider.tag === 'relace/fp4')
  assert.deepEqual(relace.latency, { p50: 498, p90: 1438 })
  assert.deepEqual(relace.throughput, { p50: 134, p90: 58 })

  // 3. A menu read afterwards answers from the warm entry and costs no GET — which is the
  //    point of the longer stats window: a refresh must not replace rows that carry speed
  //    with identical rows that do not.
  const again = await (await fetch(providersUrl)).json()
  assert.equal(again.cached, true)
  assert.deepEqual(
    again.providers.map((provider) => provider.latency),
    warmed.providers.map((provider) => provider.latency),
  )
  assert.equal(listingHits.length, 2)

  // 4. A request with no key warms nothing: there is no Authorization to read a listing
  //    with, and a keyless read would only overwrite good rows with nulls.
  assert.equal((await chat({}, { model, messages: [] })).status, 200)
  // Fire-and-forget, so give a wrongly-fired read the chance to show up before saying it did not.
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(listingHits.length, 2, 'a keyless request fires no listing read')

  // 5. The borrowed key is spent and dropped: it reaches the upstream, and nowhere else —
  //    not a log line, not a response body.
  assert.equal(listingHits[1].authorization, 'Bearer sk-not-a-real-key')
  assert.equal(
    logs.some((line) => line.includes('sk-not-a-real-key')),
    false,
    'the key never reaches a log line',
  )
  assert.equal(JSON.stringify(again).includes('sk-not-a-real-key'), false, 'nor a response body')
})

test('a listing read with a key outlives the row TTL, and expires with its own window', async (t) => {
  /* The speed numbers are a rolling 30-minute average, so an authenticated listing is worth
     keeping past the ten-minute row TTL: replacing it with identical rows whose speed is null
     would trade the only facts worth having for a freshness those facts already have. Past its
     own window it must expire, or a page would show yesterday's speed forever. */
  const port = await freePort()
  const upstreamPort = await freePort()
  const model = 'deepseek/deepseek-v4.1-flash-1017'
  const listingFor = (authed) => ({
    data: {
      endpoints: [
        {
          provider_name: 'Relace', tag: 'relace/fp4', quantization: 'fp4', status: 0,
          pricing: { prompt: '0.000000035', completion: '0.0000005' },
          uptime_last_1d: 100,
          latency_last_30m: authed ? { p50: 498, p90: 1438 } : null,
          throughput_last_30m: authed ? { p50: 134, p90: 58 } : null,
        },
      ],
    },
  })
  /** Whether each listing read carried the caller's key. */
  const authedReads = []
  const upstream = http.createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/v1/models/') && url.endsWith('/endpoints')) {
      const authed = typeof req.headers.authorization === 'string'
      authedReads.push(authed)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(listingFor(authed)))
      return
    }
    await readRequestBody(req)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  const { ctx, dispose } = createFakeContext()
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
    await dispose()
  })
  apply(ctx, { port, portFallback: false, upstream: `http://127.0.0.1:${upstreamPort}/v1` })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const providersUrl = `${origin}/__openrouter-plus/providers?model=${model}`
  const chat = (headers) => fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ model, messages: [] }),
  })

  assert.equal((await chat({ authorization: 'Bearer sk-test-key' })).status, 200)
  const warmed = await waitFor(async () => {
    const payload = await (await fetch(providersUrl)).json()
    return payload.providers[0]?.latency !== null ? payload : null
  })
  assert.equal(authedReads.length, 1)
  assert.equal(authedReads[0], true)

  /* Eleven minutes on: past the row TTL, inside the stats window. */
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  t.mock.timers.tick(11 * 60 * 1000)
  const inside = await (await fetch(providersUrl)).json()
  assert.equal(inside.cached, true)
  assert.deepEqual(inside.providers[0].latency, { p50: 498, p90: 1438 })
  assert.equal(authedReads.length, 1, 'no read: the numbers still describe the window they came from')

  /* Past the 30-minute window the numbers have rolled; the next menu open reads again — and
     because a menu open carries no key, the replacement has no speed. */
  t.mock.timers.tick(20 * 60 * 1000)
  const expired = await (await fetch(providersUrl)).json()
  assert.equal(authedReads.length, 2, 'the window ended, so the menu read again')
  assert.equal(authedReads[1], false)
  assert.equal(expired.providers[0].latency, null)
  t.mock.timers.reset()
})

test('a failed warm-up read leaves a fresh listing alone', async (t) => {
  /* The authenticated read runs *through* a fresh anonymous entry to upgrade it. Without a
     guard on the failure path, one rejected upgrade (a 429, a blip) would cache an empty list
     over a working one and blank the menu for the whole row TTL — a regression the warm-up
     introduced, because before it a read only ran when the cache was empty. */
  const port = await freePort()
  const upstreamPort = await freePort()
  const model = 'deepseek/deepseek-v4.1-flash-1017'
  let failAuthed = false
  const upstream = http.createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/v1/models/') && url.endsWith('/endpoints')) {
      const authed = typeof req.headers.authorization === 'string'
      if (authed && failAuthed) {
        res.writeHead(503, { 'content-type': 'application/json' })
        res.end('{"error":{"message":"busy"}}')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: {
          endpoints: [
            {
              provider_name: 'Relace', tag: 'relace/fp4', quantization: 'fp4', status: 0,
              pricing: { prompt: '0.000000035', completion: '0.0000005' },
              uptime_last_1d: 100,
              latency_last_30m: authed ? { p50: 498, p90: 1438 } : null,
              throughput_last_30m: null,
            },
          ],
        },
      }))
      return
    }
    await readRequestBody(req)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  const { ctx, dispose } = createFakeContext()
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
    await dispose()
  })
  apply(ctx, { port, portFallback: false, upstream: `http://127.0.0.1:${upstreamPort}/v1` })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const providersUrl = `${origin}/__openrouter-plus/providers?model=${model}`
  const menu = await (await fetch(providersUrl)).json()
  assert.equal(menu.providers.length, 1)
  assert.equal(menu.providers[0].latency, null)

  failAuthed = true
  const routed = await fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer sk-test-key' },
    body: JSON.stringify({ model, messages: [] }),
  })
  assert.equal(routed.status, 200)
  // Give the rejected background read the time to land.
  await new Promise((resolve) => setTimeout(resolve, 100))

  const after = await (await fetch(providersUrl)).json()
  assert.equal(after.providers.length, 1, 'the working listing survived a failed upgrade')
  assert.equal(after.cached, true)
  assert.equal(after.error, undefined)
})

test('a mount pointed at another upstream never spends the caller key on a listing read', async (t) => {
  /* The key the client sends belongs to the upstream it is talking to. A target mount may
     point anywhere, so warming the OpenRouter listing from such a request would hand another
     provider's credential to a host it was never meant for — the read is refused before it is
     made. A listing is only readable at the configured upstream anyway. */
  const upstreamPort = await freePort()
  const otherPort = await freePort()

  let listingHits = 0
  const upstream = http.createServer(async (req, res) => {
    if ((req.url ?? '').endsWith('/endpoints')) listingHits += 1
    await readRequestBody(req)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
  })

  let otherHits = 0
  const other = http.createServer(async (req, res) => {
    otherHits += 1
    await readRequestBody(req)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise((resolve) => other.listen(otherPort, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => {
      other.closeAllConnections?.()
      other.close(() => resolve(undefined))
    })
  })

  const origin = await bootPlugin(t, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    targets: {
      /* A target that happens to point at the configured upstream is still that upstream:
         the guard is about which host is dialled, not which mount named it. */
      ours: { upstream: `http://127.0.0.1:${upstreamPort}/v1` },
      elsewhere: { upstream: `http://127.0.0.1:${otherPort}/v1` },
    },
  })

  // Positive control: through a `/t/` mount that dials our own upstream, the read happens.
  const ourMount = await fetch(`${origin}/t/ours/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer sk-our-key' },
    body: JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash-1017', messages: [] }),
  })
  assert.equal(ourMount.status, 200)
  await waitFor(() => listingHits === 1)
  assert.equal(listingHits, 1, 'a mount pointed at this upstream still warms')

  const response = await fetch(`${origin}/t/elsewhere/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer sk-some-other-provider' },
    body: JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash-1017', messages: [] }),
  })
  assert.equal(response.status, 200)
  assert.equal(otherHits, 1, 'the request itself was forwarded to the mount it named')
  // Fire-and-forget: give a wrongly-fired read the chance to arrive before saying it did not.
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(listingHits, 1, "another provider's key is never spent on this upstream")
})

/**
 * Boot one plugin instance on its own port and return its origin.
 *
 * `contextOptions` is whatever `createFakeContext` takes — an editor or a command
 * registry — so a test can hand the plugin the service it wants to observe without
 * rebuilding the boot sequence. Omitted, the context is bare: the one composition in
 * which the relay has to manage on its own.
 */
async function bootPlugin(t, config = {}, contextOptions = {}) {
  const port = await freePort()
  const { ctx, dispose } = createFakeContext(contextOptions)
  t.after(dispose)
  apply(ctx, { port, portFallback: false, ...config })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })
  return origin
}

test('the control-API diagnostics cost nothing unless asked for', async (t) => {
  /* Off by default. This plugin also runs on metered, memory-tight hosts, and the failure
     the diagnostics explain — "not answering" while the Host is merely busy — is one an
     operator opts into debugging rather than something a default pays for. */
  const origin = await bootPlugin(t)
  const status = await (await fetch(`${origin}/__openrouter-plus/status`)).json()
  assert.equal('control' in status, false, 'an unconfigured profile reports no timing block')
})

test('with controlDiagnostics on, /status reports the slow and failed calls', async (t) => {
  const origin = await bootPlugin(t, { controlDiagnostics: true })
  const status = await (await fetch(`${origin}/__openrouter-plus/status`)).json()
  assert.ok(status.control, 'the status payload names a control block')
  assert.equal(typeof status.control.slowMs, 'number', 'and publishes its own threshold')
  assert.equal(status.control.slowMs, 1000)
  assert.ok(Array.isArray(status.control.recent))
  /* The ring is process-wide, so it may already hold what earlier tests provoked; every
     entry has to be readable — when, which route, how long, and what it answered. */
  for (const entry of status.control.recent) {
    assert.equal(typeof entry.path, 'string')
    assert.equal(typeof entry.ms, 'number')
    assert.equal(typeof entry.status, 'number')
    assert.equal(typeof entry.at, 'number')
  }
  assert.ok(status.control.recent.length <= 20, 'the ring is bounded')
})

test('a write from the terminal is accepted, and it flips that Session\'s preset', async (t) => {
  /* The gate used to accept `web` and nothing else, which made every verb the terminal
     offers a 403: the outlet would have been installed and unusable. So this asserts the
     effect rather than the status code — the preset is read back through the same route
     the command itself reads, which is the difference between "the refusal disappeared"
     and "the terminal can actually switch a Session". */
  const origin = await bootPlugin(t)
  const written = await fetch(`${origin}/__openrouter-plus/tier`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-oorp-client': 'tui' },
    body: JSON.stringify({ session: 'sess-tui-gate', preset: 'priority' }),
  })
  assert.equal(written.status, 200)
  const read = await (await fetch(`${origin}/__openrouter-plus/tier?session=sess-tui-gate`)).json()
  assert.equal(read.chosen, 'priority', 'the write is the choice the relay now reports')
})

test('the guard header the page sends still writes after the gate was widened', async (t) => {
  /* Widening a guard is the classic way to break the caller it already served. The page
     sends `web`; a list that grew must still accept what it grew from, or the fix for the
     terminal is a regression for the settings page. */
  const origin = await bootPlugin(t)
  const written = await postJson(`${origin}/__openrouter-plus/tier`, { session: 'sess-web-gate', preset: 'flex' })
  assert.equal(written.status, 200)
  assert.equal((await written.json()).chosen, 'flex')
})

test('an unknown guard value is refused, and the refusal names both front doors', async (t) => {
  /* The header is not authentication — the listener is loopback-only — it is the one
     thing that keeps a stray POST from a page, a scanner or a pasted URL out of the config
     path. A value nobody ships is therefore a refusal, and the message has to say what
     would have been accepted: somebody debugging a hand-written `curl` should not have to
     read the source to learn the vocabulary. */
  const origin = await bootPlugin(t)
  const refused = await fetch(`${origin}/__openrouter-plus/tier`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-oorp-client': 'curl' },
    body: JSON.stringify({ session: 'sess-curl-gate', preset: 'priority' }),
  })
  assert.equal(refused.status, 403)
  const message = (await refused.json()).error.message
  assert.ok(message.includes('web'), 'the refusal names the page')
  assert.ok(message.includes('tui'), 'and the terminal beside it')
  // Refused before the body was read, so nothing was recorded for that Session either.
  const read = await (await fetch(`${origin}/__openrouter-plus/tier?session=sess-curl-gate`)).json()
  assert.equal(read.chosen, null, 'a refused write is not a write')
})

test('the terminal outlet registers two commands, and their handler drives this relay', async (t) => {
  /* Three facts a transcript depends on, and none of them is the command's wording:
     the definitions arrive after the relay binds (a command has to address a live
     address), the handler resolves *this* instance rather than one that merely looks
     plausible on a machine running two profiles, and a refusal comes back as text
     instead of a thrown handler — which a UI would report as a generic failure. */
  const registry = createRecordingRegistry()
  const origin = await bootPlugin(t, {}, { commands: registry })

  /* Registration is a `.then` on the bind, not a side effect of `apply()`, so this is the
     one wait a command test cannot skip. */
  await waitFor(() => registry.definitions.length === 2)
  assert.deepEqual(
    registry.definitions.map((definition) => definition.name),
    ['openrouter-plus', 'oorp'],
    'the primary name is registered first, then the alias',
  )
  for (const definition of registry.definitions) {
    assert.equal(typeof definition.description, 'string', `/${definition.name} describes itself`)
    assert.ok(definition.description.length > 0)
    assert.equal(typeof definition.input?.hint, 'string', `/${definition.name} carries a composer hint`)
    assert.ok(definition.input.hint.length > 0)
    assert.equal(typeof definition.handler, 'function')
  }

  const primary = registry.definitions[0]
  const chosen = await primary.handler({ rawInput: 'preset flex', agent: { id: 'sess-outlet', session: { id: 'sess-outlet' } } })
  assert.equal(chosen.kind, 'success', chosen.text)
  const tier = await (await fetch(`${origin}/__openrouter-plus/tier?session=sess-outlet`)).json()
  assert.equal(tier.chosen, 'flex', 'the handler wrote through the relay this boot is listening on')

  /* A bare invocation is the one answer that names an origin, which is how the command
     shows it resolved the right instance rather than another profile's relay. */
  const status = await primary.handler({ rawInput: '', agent: { id: 'sess-outlet', session: { id: 'sess-outlet' } } })
  assert.equal(status.kind, 'success', status.text)
  assert.ok(status.text.includes(origin), `the status block names the relay it addressed (${origin})`)

  /* The API's own refusal, surfaced as a sentence: `preset nope` is a 400 from the control
     layer, and losing its wording would turn a typo into "the command failed". */
  const refused = await primary.handler({ rawInput: 'preset nope', agent: { id: 'sess-outlet', session: { id: 'sess-outlet' } } })
  assert.equal(refused.kind, 'error', 'a refused write resolves as an error result, not a rejection')
  assert.match(refused.text, /unknown preset "nope"/)
  assert.match(refused.text, /flex/, 'and it lists the presets that would have worked')
  const unchanged = await (await fetch(`${origin}/__openrouter-plus/tier?session=sess-outlet`)).json()
  assert.equal(unchanged.chosen, 'flex', 'a refused write leaves the previous choice alone')
})

test('a Host with no command registry boots, serves, and stays healthy', async (t) => {
  /* The relay is the product; the terminal outlet is an offer. A composition that hands
     the plugin no registry — a bare `cordis.yml` start, a headless Host, this fixture —
     must still serve, and say so. Booted here rather than through `bootPlugin` because the
     log line is half the evidence: the outlet reports its own absence instead of taking the
     relay down with it on the way out. */
  const port = await freePort()
  const { ctx, logs, dispose } = createFakeContext()
  t.after(dispose)
  apply(ctx, { port, portFallback: false })
  const origin = `http://127.0.0.1:${port}`
  const healthy = await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })
  assert.equal(healthy, true, 'the plugin is healthy with no UI attached')
  await waitFor(() => logs.some((line) => line.includes('terminal outlet stays off')))
  /* The outlet says so at `info` and nothing treats it as a fault. (The one warning a bare
     composition does produce is the provider-route snapshot being unavailable, which is
     about `configEditor`, not about the UI — hence matching on the outlet's own words
     rather than on the level alone.) */
  const outlet = logs.find((line) => line.includes('terminal outlet')) ?? ''
  assert.match(outlet, /^info: .*terminal outlet stays off/)
  assert.ok(
    !logs.some((line) => line.startsWith('error:')),
    'a boot with no command registry logs no error',
  )
  assert.ok(
    !logs.some((line) => line.startsWith('warn:') && /command|terminal outlet/.test(line)),
    'and draws no warning about the missing registry',
  )
  const status = await (await fetch(`${origin}/__openrouter-plus/status`)).json()
  assert.equal(status.ok, true)
  assert.equal(status.bound, true, 'and it is bound, not merely loaded')
})

// ---- server tools ---------------------------------------------------------

test('server tools: catalog, per-Session choice, profile config and relay injection', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  /** @type {Array<{ url: string, authorization: string | undefined }>} */
  const catalogReads = []
  /** @type {Array<Record<string, unknown>>} */
  const relayed = []
  const upstream = http.createServer(async (req, res) => {
    if (req.url === '/v1/tools') {
      catalogReads.push({ url: req.url, authorization: req.headers.authorization })
      if (req.headers.authorization !== 'Bearer sk-test') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'no key' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [
          {
            id: 'openrouter:web_search',
            name: 'Web search',
            summary: 'Search the web',
            status: 'active',
            supported_api_formats: ['chat-completions'],
            parameters_schema: {
              type: 'object',
              properties: {
                engine: { type: 'string', enum: ['auto', 'parallel'] },
                max_uses: { type: 'integer', minimum: 1 },
              },
            },
          },
          {
            id: 'openrouter:datetime',
            name: 'Datetime',
            summary: 'Current time',
            status: 'active',
            supported_api_formats: ['chat-completions'],
            parameters_schema: { type: 'object', properties: { timezone: { type: 'string' } } },
          },
        ],
      }))
      return
    }
    relayed.push(JSON.parse((await readRequestBody(req)).toString('utf8')))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  process.env.OPENROUTER_TEST_KEY = 'sk-test'
  const editor = createFakeEditor([
    ownRow({
      host: '127.0.0.1',
      port,
      upstream: `http://127.0.0.1:${upstreamPort}/v1`,
      targets: { up: { upstream: `http://127.0.0.1:${upstreamPort}/v1`, tier: null } },
    }),
    piAiRow({
      openrouter: {
        api: 'openai-completions',
        apiKeyEnv: 'OPENROUTER_TEST_KEY',
        baseURL: `http://127.0.0.1:${port}/t/up/v1`,
        models: [{ id: 'a/b', name: 'A B' }],
      },
    }),
  ])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  t.after(async () => {
    delete process.env.OPENROUTER_TEST_KEY
    await new Promise((resolve) => upstream.close(() => resolve(undefined)))
    await dispose()
  })
  apply(ctx, editor.rows[0].entry.options.config)
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const toolsUrl = `${origin}/__openrouter-plus/server-tools`
  const fresh = await (await fetch(`${toolsUrl}?session=s1`)).json()
  assert.equal(fresh.ok, true)
  assert.deepEqual(fresh.catalog.map((tool) => tool.id), ['openrouter:web_search', 'openrouter:datetime'])
  assert.deepEqual(fresh.default, [])
  assert.deepEqual(fresh.effective, [])
  assert.equal(fresh.inherited, true)
  assert.equal(fresh.chosen, null)
  assert.equal(fresh.catalogError, null)
  assert.equal(catalogReads.length, 1)
  assert.equal(catalogReads[0].authorization, 'Bearer sk-test', 'the catalog read spends the provider row key')

  // A second read is cached: no second upstream GET.
  await fetch(`${toolsUrl}?session=s2`)
  assert.equal(catalogReads.length, 1)

  // The guard header is required on writes.
  assert.equal((await fetch(toolsUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session: 's1', tools: ['openrouter:web_search'] }),
  })).status, 403)

  // A Session's choice is memory only.
  const chosen = await postJson(toolsUrl, { session: 's1', tools: ['openrouter:web_search'] })
  assert.equal(chosen.status, 200)
  const chosenBody = await chosen.json()
  assert.deepEqual(chosenBody.chosen, ['openrouter:web_search'])
  assert.deepEqual(chosenBody.effective, ['openrouter:web_search'])
  assert.equal(chosenBody.inherited, false)
  assert.equal(editor.writes.length, 0)

  // Unknown ids are refused.
  assert.equal((await postJson(toolsUrl, { session: 's1', tools: ['openrouter:nope'] })).status, 400)
  assert.equal((await postJson(toolsUrl, { session: 's1', tools: 'openrouter:web_search' })).status, 400)
  assert.equal((await postJson(toolsUrl, { tools: ['openrouter:web_search'] })).status, 400)

  // Explicit none is distinct from inheriting.
  const none = await (await postJson(toolsUrl, { session: 's1', tools: [] })).json()
  assert.deepEqual(none.chosen, [])
  assert.deepEqual(none.effective, [])
  assert.equal(none.inherited, false)
  const cleared = await (await postJson(toolsUrl, { session: 's1', tools: null })).json()
  assert.equal(cleared.chosen, null)
  assert.equal(cleared.inherited, true)

  // The profile preference is one config write.
  const saved = await postJson(`${toolsUrl}/config`, {
    default: ['openrouter:web_search'],
    parameters: { 'openrouter:web_search': { engine: 'parallel', max_uses: 3 } },
  })
  assert.equal(saved.status, 200)
  assert.deepEqual((await saved.json()).serverTools, {
    default: ['openrouter:web_search'],
    parameters: { 'openrouter:web_search': { engine: 'parallel', max_uses: 3 } },
  })
  assert.equal(editor.writes.length, 1)
  assert.deepEqual(editor.writes[0].next.serverTools, {
    default: ['openrouter:web_search'],
    parameters: { 'openrouter:web_search': { engine: 'parallel', max_uses: 3 } },
  })
  // An unknown default id is refused when the catalog is loaded.
  assert.equal((await postJson(`${toolsUrl}/config`, { default: ['openrouter:nope'] })).status, 400)

  // Reload with the written config: the relay now injects the default tool.
  await dispose()
  const reloaded = createFakeContext({ configEditor: editor })
  t.after(reloaded.dispose)
  apply(reloaded.ctx, editor.rows[0].entry.options.config)
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })
  const send = (session) => fetch(`${origin}/t/up/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session-id': session },
    body: JSON.stringify({ model: 'a/b', tools: [{ type: 'function', function: { name: 'read_file' } }] }),
  })
  assert.equal((await send('s1')).status, 200)
  assert.deepEqual(relayed[0].tools, [
    { type: 'function', function: { name: 'read_file' } },
    { type: 'openrouter:web_search', parameters: { engine: 'parallel', max_uses: 3 } },
  ])
  // A Session override replaces the default set.
  assert.equal((await postJson(toolsUrl, { session: 's1', tools: ['openrouter:datetime'] })).status, 200)
  assert.equal((await send('s1')).status, 200)
  assert.deepEqual(relayed[1].tools, [
    { type: 'function', function: { name: 'read_file' } },
    { type: 'openrouter:datetime' },
  ])
})

test('the server-tools catalog resolves a provider row key through the credentials service', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  /** @type {string | undefined} */
  let seenAuthorization
  const upstream = http.createServer((req, res) => {
    if (req.url === '/v1/tools') {
      seenAuthorization = req.headers.authorization
      if (req.headers.authorization !== 'Bearer sk-cred') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'openrouter:web_search', name: 'Web search', status: 'active' }] }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  const editor = createFakeEditor([
    ownRow({
      host: '127.0.0.1',
      port,
      upstream: `http://127.0.0.1:${upstreamPort}/v1`,
      targets: {
        up: { upstream: `http://127.0.0.1:${upstreamPort}/v1`, tier: null, provider: 'openrouter' },
      },
    }),
    piAiRow({
      routerplus: {
        api: 'openai-completions',
        apiKeyEnv: 'ROUTERPLUS_CRED_KEY',
        baseURL: 'https://api.routerplus.com/v1',
        models: [],
      },
      openrouter: {
        api: 'openai-completions',
        apiKeyEnv: 'OPENROUTER_CRED_KEY',
        baseURL: `http://127.0.0.1:${port}/t/up/v1`,
        models: [],
      },
    }),
  ])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  const realGet = ctx.get
  ctx.get = (name) => (name === 'credentials'
    ? {
        resolve: async (ref) => {
          if (ref === 'OPENROUTER_CRED_KEY') return { value: 'sk-cred' }
          if (ref === 'ROUTERPLUS_CRED_KEY') return { value: 'sk-wrong' }
          return undefined
        },
      }
    : realGet(name))
  t.after(async () => {
    await new Promise((resolve) => upstream.close(() => resolve(undefined)))
    await dispose()
  })
  apply(ctx, editor.rows[0].entry.options.config)
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })
  const answer = await (await fetch(`${origin}/__openrouter-plus/server-tools?session=s1`)).json()
  assert.equal(answer.ok, true)
  assert.equal(answer.catalogError, null)
  assert.deepEqual(answer.catalog.map((tool) => tool.id), ['openrouter:web_search'])
  assert.equal(seenAuthorization, 'Bearer sk-cred')
})

test('a subagent inherits the parent Session server tools unless it chose its own', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  /** @type {Array<Record<string, unknown>>} */
  const relayed = []
  const upstream = http.createServer(async (req, res) => {
    if (req.url === '/v1/tools') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [
          { id: 'openrouter:web_search', name: 'Web search', status: 'active' },
          { id: 'openrouter:datetime', name: 'Datetime', status: 'active' },
        ],
      }))
      return
    }
    relayed.push(JSON.parse((await readRequestBody(req)).toString('utf8')))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  process.env.OPENROUTER_INHERIT_KEY = 'sk-inherit'
  const editor = createFakeEditor([
    ownRow({
      host: '127.0.0.1',
      port,
      upstream: `http://127.0.0.1:${upstreamPort}/v1`,
      targets: { up: { upstream: `http://127.0.0.1:${upstreamPort}/v1`, tier: null } },
    }),
    piAiRow({
      openrouter: {
        api: 'openai-completions',
        apiKeyEnv: 'OPENROUTER_INHERIT_KEY',
        baseURL: `http://127.0.0.1:${port}/t/up/v1`,
        models: [{ id: 'a/b', name: 'A B' }],
      },
    }),
  ])
  const headers = {
    'parent-1': { id: 'parent-1' },
    'child-1': { id: 'child-1', parentSession: 'parent-1' },
    'grandchild-1': { id: 'grandchild-1', parentSession: 'child-1' },
    'child-own': { id: 'child-own', parentSession: 'parent-1' },
  }
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  const realGet = ctx.get
  ctx.get = (name) => {
    if (name === 'sessions') {
      return {
        get: async (id) => (headers[id] === undefined ? undefined : { header: headers[id] }),
      }
    }
    return realGet(name)
  }
  t.after(async () => {
    delete process.env.OPENROUTER_INHERIT_KEY
    await new Promise((resolve) => upstream.close(() => resolve(undefined)))
    await dispose()
  })
  apply(ctx, editor.rows[0].entry.options.config)
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })
  const toolsUrl = `${origin}/__openrouter-plus/server-tools`
  const setParent = await postJson(toolsUrl, { session: 'parent-1', tools: ['openrouter:web_search'] })
  assert.equal(setParent.status, 200)

  const child = await (await fetch(`${toolsUrl}?session=child-1`)).json()
  assert.deepEqual(child.chosen, null)
  assert.deepEqual(child.effective, ['openrouter:web_search'])
  assert.equal(child.inherited, true)
  assert.equal(child.source, 'parent')
  assert.equal(child.parent, 'parent-1')

  const grandchild = await (await fetch(`${toolsUrl}?session=grandchild-1`)).json()
  assert.deepEqual(grandchild.effective, ['openrouter:web_search'])
  assert.equal(grandchild.source, 'parent')
  assert.equal(grandchild.parent, 'parent-1')

  const own = await (await postJson(toolsUrl, { session: 'child-own', tools: ['openrouter:datetime'] })).json()
  assert.deepEqual(own.chosen, ['openrouter:datetime'])
  assert.deepEqual(own.effective, ['openrouter:datetime'])
  assert.equal(own.inherited, false)
  assert.equal(own.source, 'session')

  const send = (session) => fetch(`${origin}/t/up/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session-id': session },
    body: JSON.stringify({ model: 'a/b', messages: [] }),
  })
  assert.equal((await send('child-1')).status, 200)
  assert.deepEqual(relayed[0].tools, [{ type: 'openrouter:web_search' }])
  assert.equal((await send('child-own')).status, 200)
  assert.deepEqual(relayed[1].tools, [{ type: 'openrouter:datetime' }])
})

test('the plugin tells a live Agent about selected server tools', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  const upstream = http.createServer((req, res) => {
    if (req.url === '/v1/tools') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [
          { id: 'openrouter:web_search', name: 'Web search', status: 'active' },
          { id: 'openrouter:datetime', name: 'Datetime', status: 'active' },
        ],
      }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  process.env.OPENROUTER_CONTEXT_KEY = 'sk-context'
  const editor = createFakeEditor([
    ownRow({ host: '127.0.0.1', port, upstream: `http://127.0.0.1:${upstreamPort}/v1` }),
    piAiRow({
      openrouter: {
        api: 'openai-completions',
        apiKeyEnv: 'OPENROUTER_CONTEXT_KEY',
        baseURL: `http://127.0.0.1:${port}/t/up/v1`,
        models: [],
      },
    }),
  ])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  /** @type {Record<string, Array<(payload: any) => any>>} */
  const handlers = {}
  ctx.on = (name, handler) => {
    if (handlers[name] === undefined) handlers[name] = []
    handlers[name].push(handler)
    return () => {}
  }
  /** @type {Map<string, { session: string, messages: any[] }>} */
  const agents = new Map()
  const makeAgent = (session) => {
    const record = { session, messages: [] }
    agents.set(session, record)
    return {
      session: { id: session },
      inject: (message) => { record.messages.push(message) },
    }
  }
  makeAgent('s1')
  const headers = { 's1': { id: 's1' }, 'child-1': { id: 'child-1', parentSession: 's1' } }
  const realGet = ctx.get
  ctx.get = (name) => {
    if (name === 'agents') return { get: (id) => (agents.has(id) ? { session: { id }, inject: (message) => { agents.get(id).messages.push(message) } } : undefined) }
    if (name === 'sessions') return { get: async (id) => (headers[id] === undefined ? undefined : { header: headers[id] }) }
    return realGet(name)
  }
  t.after(async () => {
    delete process.env.OPENROUTER_CONTEXT_KEY
    await new Promise((resolve) => upstream.close(() => resolve(undefined)))
    await dispose()
  })
  apply(ctx, editor.rows[0].entry.options.config)
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })
  const toolsUrl = `${origin}/__openrouter-plus/server-tools`
  assert.equal((await postJson(toolsUrl, { session: 's1', tools: ['openrouter:web_search'] })).status, 200)
  const first = agents.get('s1').messages
  assert.equal(first.length, 1)
  assert.equal(first[0].role, 'user')
  assert.equal(first[0].source.kind, 'openrouter-plus')
  assert.match(first[0].content[0].text, /web_search/)
  assert.match(first[0].content[0].text, /model-callable/)

  // A newly created subagent inherits the parent's tools and gets the note too.
  const childAgent = makeAgent('child-1')
  await handlers['agent/created'][0]({ agent: childAgent })
  const childMessages = agents.get('child-1').messages
  assert.equal(childMessages.length, 1)
  assert.match(childMessages[0].content[0].text, /web_search/)

  // Clearing the selection tells the live Agent the tools are gone.
  assert.equal((await postJson(toolsUrl, { session: 's1', tools: null })).status, 200)
  const cleared = agents.get('s1').messages
  assert.equal(cleared.length, 2)
  assert.match(cleared[1].content[0].text, /no longer selected/)
})

/* ── RouterPlus as a second provider ─────────────────────────────────────── */

const ROUTERPLUS_CATALOG = {
  models: [
    {
      id: 'claude-haiku-4-5',
      display_name: 'Claude Haiku 4.5',
      output_modalities: ['text'],
      providers: [
        {
          id: 'anthropic',
          name: 'Anthropic',
          dialect: 'anthropic',
          prompt_logging: 'retained',
          pricing_usd_per_million: { prompt: '1', cached_prompt: '0.1', completion: '5' },
        },
        {
          id: 'openai',
          name: 'OpenAI',
          dialect: 'openai',
          prompt_logging: 'none',
          pricing_usd_per_million: { prompt: '0.8', completion: '4' },
        },
      ],
      served_by: [
        { id: 'anthropic', name: 'Anthropic', zdr: false, routes: [{ via: 'anthropic', direct: true }] },
        { id: 'openai', name: 'OpenAI', zdr: true, routes: [{ via: 'openai', direct: true }] },
      ],
      context_length: 200000,
      max_output_tokens: 64000,
      pricing_usd_per_million: { prompt: '1', cached_prompt: '0.1', completion: '5' },
    },
    {
      id: 'deepseek/deepseek-v4.1-flash-1214',
      display_name: 'DeepSeek V4.1 Flash 1214',
      output_modalities: ['text'],
      providers: [
        {
          id: 'deepinfra',
          name: 'DeepInfra',
          dialect: 'openai',
          prompt_logging: 'none',
          pricing_usd_per_million: { prompt: '0.1', completion: '0.3' },
        },
      ],
      served_by: [{ id: 'deepinfra', name: 'DeepInfra', zdr: false, routes: [{ via: 'deepinfra', direct: true }] }],
      context_length: 1040000,
      max_output_tokens: 943718,
      pricing_usd_per_million: { prompt: '0.1', completion: '0.3' },
    },
    {
      id: 'gpt-image-2',
      display_name: 'GPT Image 2',
      output_modalities: ['image'],
      providers: [{ id: 'openai', name: 'OpenAI', dialect: 'openai', prompt_logging: 'none', pricing_usd_per_million: {} }],
      served_by: [],
      context_length: null,
      max_output_tokens: null,
    },
  ],
}

const ROUTERPLUS_TOOLS = {
  tools: [
    { id: 'tako-search', name: 'Tako Search', provider: 'tako', kind: 'server_tool', call: 'tako:search', prices: [{ usd: '0.007', unit: 'call' }], free: false, docs: 'https://app.routerplus.com/docs/tako-search' },
    { id: 'parallel-search', name: 'Parallel Search', provider: 'parallel', kind: 'server_tool', call: 'parallel:search', prices: [{ usd: '0.001', unit: 'call' }], free: true, docs: 'https://app.routerplus.com/docs/parallel-search' },
    { id: 'parallel-research', name: 'Parallel Research', provider: 'parallel', kind: 'server_tool', call: 'parallel:research', prices: [{ usd: '0.01', unit: 'call' }], free: false, docs: 'https://app.routerplus.com/docs/parallel-research' },
    { id: 'parallel-tasks', name: 'Parallel Task runs', provider: 'parallel', kind: 'route', call: 'POST /v1/parallel/tasks/runs', prices: [], free: false },
  ],
}

/** Redirect the two public RouterPlus catalog reads to fixtures; everything else is real. */
function stubRouterPlusPublic(t, { catalog = ROUTERPLUS_CATALOG, tools = ROUTERPLUS_TOOLS } = {}) {
  const realFetch = globalThis.fetch
  let modelsHits = 0
  let toolsHits = 0
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url === 'https://app.routerplus.com/api/models.json') {
      modelsHits += 1
      return new Response(JSON.stringify(catalog), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url === 'https://app.routerplus.com/api/tools.json') {
      toolsHits += 1
      return new Response(JSON.stringify(tools), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return realFetch(input, init)
  }
  t.after(() => {
    globalThis.fetch = realFetch
  })
  return { modelsHits: () => modelsHits, toolsHits: () => toolsHits }
}

/** Boot a plugin with an editor row and a credential resolver. */
async function bootEditorPlugin(t, { port, config = {}, providers = {}, credentials = {} }) {
  const editor = createFakeEditor([ownRow({ host: '127.0.0.1', port, ...config }), piAiRow(providers)])
  const { ctx, dispose, listeners } = createFakeContext({ configEditor: editor })
  t.after(dispose)
  const realGet = ctx.get
  ctx.get = (name) => (name === 'credentials'
    ? {
        resolve: async (ref) => (Object.hasOwn(credentials, ref) ? { value: credentials[ref] } : undefined),
      }
    : realGet(name))
  apply(ctx, editor.rows[0].entry.options.config)
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })
  return { origin, editor, port, ctx, listeners }
}

test('normalizeConfig records provider kinds and RouterPlus defaults', () => {
  const defaults = normalizeConfig(undefined)
  assert.equal(defaults.provider, 'openrouter')
  assert.deepEqual(defaults.routerplus, {
    defaultPreset: 'auto',
    maxPrice: null,
    serverTools: { default: [], parameters: {} },
  })

  const detected = normalizeConfig({
    upstream: 'https://api-in.routerplus.com/v1',
    targets: {
      rp: { upstream: 'https://api.routerplus.com/v1' },
      or: { upstream: 'https://openrouter.ai/api/v1' },
      custom: { upstream: 'https://gateway.example/v1', provider: 'routerplus', tier: 'flex' },
    },
  })
  assert.equal(detected.provider, 'routerplus', 'the global upstream detects a RouterPlus host')
  assert.equal(detected.targets.rp.provider, 'routerplus', 'a legacy target detects RouterPlus from its domain')
  assert.equal(detected.targets.rp.tier, null, 'RouterPlus targets carry no service tier')
  assert.equal(detected.targets.or.provider, 'openrouter')
  assert.equal(detected.targets.custom.provider, 'routerplus', 'an explicit provider wins over the domain')
  assert.equal(detected.targets.custom.tier, null)

  const explicitTarget = normalizeConfig({
    targets: { rp: { upstream: 'https://api.routerplus.com/v1', provider: 'routerplus' } },
  })
  assert.equal(explicitTarget.targets.rp.provider, 'routerplus')
  assert.equal(explicitTarget.targets.rp.tier, null)

  const explicit = normalizeConfig({ provider: 'routerplus', upstream: 'https://proxy.example/v1' })
  assert.equal(explicit.provider, 'routerplus')
})

test('targets detect RouterPlus from the domain and allow a provider switch', async (t) => {
  const port = await freePort()
  const editor = createFakeEditor([
    ownRow({ host: '127.0.0.1', port }),
    piAiRow({
      routerplus: {
        displayName: 'RouterPlus',
        api: 'openai-completions',
        apiKeyEnv: 'ROUTERPLUS_KEY',
        baseURL: 'https://api.routerplus.com/v1',
        models: [{ id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5' }],
      },
    }),
  ])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  t.after(dispose)
  apply(ctx, { port, portFallback: false })
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })

  const registered = await (await postJson(`${origin}/__openrouter-plus/targets/register`, {
    upstream: 'https://api.routerplus.com/v1',
  })).json()
  assert.equal(registered.target.provider, 'routerplus')
  assert.equal(registered.target.tier, null)

  const switched = await (await postJson(`${origin}/__openrouter-plus/targets/register`, {
    id: registered.target.id,
    upstream: 'https://api.routerplus.com/v1',
    provider: 'openrouter',
  })).json()
  assert.equal(switched.target.provider, 'openrouter')
  assert.equal(editor.rows[0].entry.options.config.targets[registered.target.id].provider, 'openrouter')

  const attached = await (await postJson(`${origin}/__openrouter-plus/routes/attach`, {
    route: 'routerplus',
    upstream: 'https://api.routerplus.com/v1',
    provider: 'routerplus',
  })).json()
  assert.equal(attached.target.provider, 'routerplus')
  assert.equal(editor.rows[0].entry.options.config.targets[registered.target.id].provider, 'routerplus')
  assert.equal(editor.rows[1].entry.options.config.providers.routerplus.baseURL, `${origin}/t/${registered.target.id}/v1`)
})

test('RouterPlus routing control API validates and persists Session choices and defaults', async (t) => {
  const stub = stubRouterPlusPublic(t)
  const port = await freePort()
  const config = {
    routerplus: {
      serverTools: { default: ['tako:search'], parameters: {} },
    },
  }
  const { origin, editor } = await bootEditorPlugin(t, { port, config })
  const routingUrl = `${origin}/__openrouter-plus/routerplus/routing`

  const cold = await (await fetch(`${routingUrl}?session=s1&model=claude-haiku-4-5`)).json()
  assert.equal(cold.preset, 'auto')
  assert.equal(stub.modelsHits(), 0, 'a cold routing GET does not wait on the public catalog')

  const written = await postJson(routingUrl, {
    session: 's1',
    model: 'claude-haiku-4-5',
    preset: 'nofallback',
    pin: 'anthropic',
    maxPrice: { prompt: 3, completion: 15 },
  })
  assert.equal(written.status, 200)
  const state = await written.json()
  assert.equal(state.provider, 'routerplus')
  assert.equal(state.preset, 'nofallback')
  assert.deepEqual(state.pin, { tag: 'anthropic', name: 'Anthropic' })
  assert.deepEqual(state.maxPrice, { prompt: 3, completion: 15 })
  assert.deepEqual(state.presets, ['auto', 'cheapest', 'nofallback', 'strict'])
  assert.equal(state.default.preset, 'auto')
  assert.deepEqual(state.providers.map((provider) => provider.tag), ['anthropic', 'openai'])

  const read = await (await fetch(`${routingUrl}?session=s1&model=claude-haiku-4-5`)).json()
  assert.equal(read.preset, 'nofallback')
  assert.deepEqual(read.pin, { tag: 'anthropic', name: 'Anthropic' })

  const savedDefault = await postJson(`${origin}/__openrouter-plus/routerplus/routing/default`, {
    preset: 'cheapest',
    maxPrice: { completion: 20 },
  })
  assert.equal(savedDefault.status, 200)
  assert.deepEqual((await savedDefault.json()).default, { preset: 'cheapest', maxPrice: { completion: 20 } })
  assert.equal(editor.rows[0].entry.options.config.routerplus.defaultPreset, 'cheapest')
  assert.deepEqual(editor.rows[0].entry.options.config.routerplus.maxPrice, { completion: 20 })
  assert.deepEqual(editor.rows[0].entry.options.config.routerplus.serverTools.default, ['tako:search'])

  const cleared = await (await postJson(routingUrl, {
    session: 's1',
    model: 'claude-haiku-4-5',
    preset: null,
    pin: null,
    maxPrice: null,
  })).json()
  assert.equal(cleared.preset, 'cheapest', 'a cleared Session inherits the saved default')
  assert.equal(cleared.pin, null)
  assert.equal(cleared.maxPrice, null)

  assert.equal((await postJson(routingUrl, { session: 's1', preset: 'turbo' })).status, 400)
  assert.equal((await postJson(routingUrl, { session: 's1', maxPrice: { prompt: -1 } })).status, 400)
  const byokPin = await postJson(routingUrl, {
    session: 's1',
    model: 'claude-haiku-4-5',
    pin: 'azure',
  })
  assert.equal(byokPin.status, 200, 'a BYOK profile label is accepted even when the catalog does not list it')
  assert.deepEqual((await byokPin.json()).pin, { tag: 'azure', name: 'azure' })
  const unknownPin = await postJson(routingUrl, {
    session: 's1',
    model: 'claude-haiku-4-5',
    pin: 'not-a-provider',
  })
  assert.equal(unknownPin.status, 404)

  const targets = await (await fetch(`${origin}/__openrouter-plus/targets`)).json()
  assert.equal(targets.providers.routerplus.default, 'cheapest')
  assert.deepEqual(targets.providers.routerplus.maxPrice, { completion: 20 })
})

test('RouterPlus provider listing returns catalog rows without OpenRouter-only facts', async (t) => {
  stubRouterPlusPublic(t)
  const origin = await bootPlugin(t)
  const answer = await (await fetch(`${origin}/__openrouter-plus/providers?provider=routerplus&model=claude-haiku-4-5`)).json()
  assert.equal(answer.ok, true)
  assert.equal(answer.provider, 'routerplus')
  assert.deepEqual(answer.providers.map((row) => row.tag), ['anthropic', 'openai'])
  const anthropic = answer.providers[0]
  assert.equal(anthropic.inputPrice, 1)
  assert.equal(anthropic.outputPrice, 5)
  assert.equal(anthropic.cacheReadPrice, 0.1)
  assert.equal(anthropic.promptLogging, 'retained')
  assert.equal(anthropic.zdr, false)
  assert.equal(anthropic.precision, 'unknown')
  assert.equal(anthropic.latency, null)
  assert.equal(anthropic.throughput, null)
  assert.equal(answer.providers[1].zdr, true)
  assert.deepEqual(answer.groups, [{ id: 'standard', tags: ['anthropic', 'openai'] }])

  const dated = await (await fetch(`${origin}/__openrouter-plus/providers?provider=routerplus&model=claude-haiku-4-5-20251001`)).json()
  assert.deepEqual(dated.providers.map((row) => row.tag), ['anthropic', 'openai'], 'a dated id matches its family')

  const missing = await (await fetch(`${origin}/__openrouter-plus/providers?provider=routerplus&model=not-a-model`)).json()
  assert.equal(missing.ok, true)
  assert.deepEqual(missing.providers, [])
  assert.match(missing.error, /not in the RouterPlus public catalog/)
  assert.equal((await fetch(`${origin}/__openrouter-plus/providers?provider=routerplus`)).status, 400)
})

test('RouterPlus model sync merges the public catalog and adds bare ids', async (t) => {
  stubRouterPlusPublic(t)
  const port = await freePort()
  const upstreamPort = await freePort()
  let seenAuthorization = null
  const upstream = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      seenAuthorization = req.headers.authorization
      if (req.headers.authorization !== 'Bearer rp-key') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        object: 'list',
        data: [
          { id: 'claude-haiku-4-5', object: 'model', owned_by: 'anthropic', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
          { id: 'deepseek/deepseek-v4.1-flash-1214', object: 'model', owned_by: 'deepinfra', architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
          { id: 'gpt-image-2', object: 'model', owned_by: 'openai', architecture: { input_modalities: ['text'], output_modalities: ['image'] } },
          { id: 'rp-haiku-4-5', object: 'model', owned_by: 'anthropic', canonical_slug: 'claude-haiku-4-5', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
        ],
      }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
  })

  const { origin, editor } = await bootEditorPlugin(t, {
    port,
    config: {
      targets: {
        rp: { upstream: `http://127.0.0.1:${upstreamPort}/v1`, tier: null, provider: 'routerplus' },
      },
    },
    providers: {
      routerplus: {
        displayName: 'RouterPlus',
        api: 'openai-completions',
        apiKeyEnv: 'ROUTERPLUS_KEY',
        baseURL: `http://127.0.0.1:${port}/t/rp/v1`,
        models: [{ id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5' }],
      },
    },
    credentials: { ROUTERPLUS_KEY: 'rp-key' },
  })

  const listing = await (await fetch(`${origin}/__openrouter-plus/models?route=routerplus`)).json()
  assert.equal(seenAuthorization, 'Bearer rp-key')
  assert.equal(listing.provider, 'routerplus')
  assert.deepEqual(listing.models.map((model) => model.id), ['claude-haiku-4-5', 'deepseek/deepseek-v4.1-flash-1214'])
  const haiku = listing.models.find((model) => model.id === 'claude-haiku-4-5')
  assert.equal(haiku.contextWindow, 200000)
  assert.equal(haiku.maxTokens, 64000)
  assert.deepEqual(haiku.input, ['image'])
  assert.equal(haiku.inRoute, true)
  assert.equal('pricing' in haiku, false, 'route entries stay DSH-safe')

  const added = await postJson(`${origin}/__openrouter-plus/models/add`, {
    route: 'routerplus',
    models: ['deepseek/deepseek-v4.1-flash-1214'],
  })
  assert.equal(added.status, 200)
  const models = editor.rows[1].entry.options.config.providers.routerplus.models
  assert.equal(models.length, 2)
  const deepseek = models.find((model) => model.id === 'deepseek/deepseek-v4.1-flash-1214')
  assert.equal(deepseek.contextWindow, 1040000)
  assert.equal(deepseek.maxTokens, 943718)
})

test('RouterPlus server tools catalog, Session choice and config stay separate from OpenRouter', async (t) => {
  stubRouterPlusPublic(t)
  const port = await freePort()
  const config = {
    serverTools: { default: ['openrouter:web_search'], parameters: { 'openrouter:web_search': { engine: 'parallel' } } },
    routerplus: { serverTools: { default: [], parameters: {} } },
  }
  const { origin, editor } = await bootEditorPlugin(t, { port, config })
  const toolsUrl = `${origin}/__openrouter-plus/server-tools`

  const fresh = await (await fetch(`${toolsUrl}?provider=routerplus&session=s1`)).json()
  assert.equal(fresh.provider, 'routerplus')
  assert.deepEqual(fresh.catalog.map((tool) => tool.id), ['tako:search', 'parallel:search', 'parallel:research'])
  assert.deepEqual(fresh.default, [])

  const chosen = await (await postJson(toolsUrl, {
    session: 's1',
    provider: 'routerplus',
    tools: ['tako:search'],
  })).json()
  assert.deepEqual(chosen.effective, ['tako:search'])
  assert.equal((await postJson(toolsUrl, {
    session: 's1',
    provider: 'routerplus',
    tools: ['openrouter:web_search'],
  })).status, 400, 'an OpenRouter tool id is refused on RouterPlus')

  const saved = await postJson(`${origin}/__openrouter-plus/server-tools/config`, {
    provider: 'routerplus',
    serverTools: {
      default: ['parallel:search'],
      parameters: { 'parallel:search': { max_uses: 3, mode: 'advanced' } },
    },
  })
  assert.equal(saved.status, 200)
  assert.deepEqual(editor.rows[0].entry.options.config.routerplus.serverTools.default, ['parallel:search'])
  assert.deepEqual(editor.rows[0].entry.options.config.routerplus.serverTools.parameters['parallel:search'], {
    max_uses: 3,
    mode: 'advanced',
  })
  assert.deepEqual(editor.rows[0].entry.options.config.serverTools.default, ['openrouter:web_search'])

  const inherited = await (await fetch(`${toolsUrl}?provider=routerplus&session=s2`)).json()
  assert.deepEqual(inherited.effective, ['parallel:search'])
  assert.deepEqual(inherited.parameters['parallel:search'], { max_uses: 3, mode: 'advanced' })
})

test('relay-bound RouterPlus requests carry the Session id when pi-ai does not send one', async (t) => {
  const port = await freePort()
  const { listeners } = await bootEditorPlugin(t, {
    port,
    config: {
      targets: {
        rp: { upstream: 'https://api.routerplus.com/v1', tier: null, provider: 'routerplus' },
      },
    },
    providers: {
      routerplus: {
        displayName: 'RouterPlus',
        api: 'openai-completions',
        apiKeyEnv: 'ROUTERPLUS_KEY',
        baseURL: `http://127.0.0.1:${port}/t/rp/v1`,
        models: [{ id: 'deepseek/deepseek-v4.1-flash-1214', name: 'DeepSeek' }],
      },
    },
  })
  const hooks = listeners.get('llm-pi-ai/request-headers') ?? []
  assert.equal(hooks.length, 1)
  const run = (request, headers = new Headers()) => hooks[0](request, headers, () => headers)
  const routed = run({
    provider: 'routerplus',
    model: 'deepseek/deepseek-v4.1-flash-1214',
    baseURL: `http://127.0.0.1:${port}/t/rp/v1`,
    sessionId: 'session-abc',
  })
  assert.equal(routed.get('x-session-id'), 'session-abc')
  const explicit = new Headers({ 'x-session-id': 'session-explicit' })
  run({
    provider: 'routerplus',
    model: 'deepseek/deepseek-v4.1-flash-1214',
    baseURL: `http://127.0.0.1:${port}/t/rp/v1`,
    sessionId: 'session-abc',
  }, explicit)
  assert.equal(explicit.get('x-session-id'), 'session-explicit', 'a caller-provided Session header wins')
  const direct = run({
    provider: 'routerplus',
    model: 'deepseek/deepseek-v4.1-flash-1214',
    baseURL: 'https://api.routerplus.com/v1',
    sessionId: 'session-abc',
  })
  assert.equal(direct.get('x-session-id'), null, 'a non-relay endpoint gets no Session header')
  const noSession = run({
    provider: 'routerplus',
    model: 'deepseek/deepseek-v4.1-flash-1214',
    baseURL: `http://127.0.0.1:${port}/t/rp/v1`,
  })
  assert.equal(noSession.get('x-session-id'), null, 'no Session id means no header')
})

test('the RouterPlus server-tool note sends the model to direct provider calls', async (t) => {
  const port = await freePort()
  const editor = createFakeEditor([
    ownRow({
      host: '127.0.0.1',
      port,
      routerplus: { serverTools: { default: ['parallel:search'], parameters: {} } },
    }),
    piAiRow({ routerplus: { api: 'openai-completions', apiKeyEnv: 'ROUTERPLUS_KEY', baseURL: `http://127.0.0.1:${port}/t/rp/v1`, models: [] } }),
  ])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  /** @type {Record<string, Function[]>} */
  const handlers = {}
  ctx.on = (name, handler) => {
    ;(handlers[name] ??= []).push(handler)
    return () => {}
  }
  t.after(dispose)
  apply(ctx, editor.rows[0].entry.options.config)
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })
  const messages = []
  const agent = { session: { id: 's1' }, inject: (message) => messages.push(message) }
  await handlers['agent/created'][0]({ agent })
  assert.equal(messages.length, 1)
  const note = messages[0].content[0].text
  assert.match(note, /parallel_search/)
  assert.match(note, /top-level tool calls/)
  assert.match(note, /not call them through run_code or tools\.\*/)
  assert.match(note, /Parallel MCP/)
})

test('RouterPlus usage endpoint reads balance and limits with the route key', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  let seenAuthorization = null
  const upstream = http.createServer((req, res) => {
    seenAuthorization = req.headers.authorization
    if (req.headers.authorization !== 'Bearer rp-key') {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end('{}')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url === '/v1/usage') {
      res.end(JSON.stringify({
        balance_usd: 12.5,
        credited_usd: 20,
        spent_usd: 7.5,
        recent_attempts: [
          {
            request_id: 'req-1',
            deployment: 'anthropic',
            model: 'claude-haiku-4-5',
            outcome: 'completed',
            input_tokens: 100,
            output_tokens: 20,
            cost_usd: 0.0002,
            billing_source: 'house',
            at: '2026-12-29T10:00:00Z',
          },
        ],
      }))
      return
    }
    if (req.url === '/v1/limits?model=claude-haiku-4-5') {
      res.end(JSON.stringify({ rpm: 300, max_output_tokens: 64000 }))
      return
    }
    res.end('{}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
  })

  const { origin } = await bootEditorPlugin(t, {
    port,
    config: {
      targets: {
        rp: { upstream: `http://127.0.0.1:${upstreamPort}/v1`, tier: null, provider: 'routerplus' },
      },
    },
    providers: {
      routerplus: {
        displayName: 'RouterPlus',
        api: 'openai-completions',
        apiKeyEnv: 'ROUTERPLUS_KEY',
        baseURL: `http://127.0.0.1:${port}/t/rp/v1`,
        models: [{ id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5' }],
      },
    },
    credentials: { ROUTERPLUS_KEY: 'rp-key' },
  })

  const answer = await (await fetch(`${origin}/__openrouter-plus/routerplus/usage?route=routerplus&model=claude-haiku-4-5`)).json()
  assert.equal(answer.ok, true)
  assert.equal(answer.provider, 'routerplus')
  assert.equal(answer.balanceUsd, 12.5)
  assert.equal(answer.creditedUsd, 20)
  assert.equal(answer.spentUsd, 7.5)
  assert.equal(answer.recentAttempts.length, 1)
  assert.equal(answer.recentAttempts[0].requestId, 'req-1')
  assert.equal(answer.recentAttempts[0].costUsd, 0.0002)
  assert.equal(answer.limits.rpm, 300)
  assert.equal(seenAuthorization, 'Bearer rp-key')
})

test('RouterPlus target applies routing, tools, session affinity and response telemetry', async (t) => {
  stubRouterPlusPublic(t)
  const port = await freePort()
  const upstreamPort = await freePort()
  /** @type {Array<{ body: any, headers: any }>} */
  const seen = []
  let generationHits = 0
  const upstream = http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const raw = await readRequestBody(req)
      seen.push({ body: JSON.parse(raw), headers: req.headers })
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-request-id': 'req-1',
        'x-tm-provider': 'anthropic',
        'x-tm-attempts': '2',
        'x-tm-dropped-params': 'seed, store',
        'x-tm-route-role': 'fallback',
        'x-tm-remaining-rpm': '99',
        'x-tm-remaining-tpm': '1000',
        'x-tm-server-tools': 'tako_search=1',
      })
      res.end(JSON.stringify({
        id: 'chatcmpl-1',
        object: 'chat.completion',
        model: 'claude-haiku-4-5',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.0001 },
      }))
      return
    }
    if (req.method === 'GET' && req.url === '/v1/generation?id=req-1') {
      generationHits += 1
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        request_id: 'req-1',
        admission_events: [],
        attempts: [
          {
            attempt: 1,
            deployment: 'openai',
            model: 'claude-haiku-4-5',
            outcome: 'failed',
            cost_usd: 0.00002,
            tokens: { input: 10, cached: 0, cache_write: 0, output: 0, reasoning: 0 },
          },
          {
            attempt: 2,
            deployment: 'anthropic',
            model: 'claude-haiku-4-5',
            outcome: 'completed',
            cost_usd: 0.0001,
            billing_source: 'house',
            inference_cost_usd: 0.0001,
            tokens: { input: 10, cached: 0, cache_write: 0, output: 5, reasoning: 0 },
          },
        ],
      }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
  })

  const { origin } = await bootEditorPlugin(t, {
    port,
    config: {
      targets: {
        rp: { upstream: `http://127.0.0.1:${upstreamPort}/v1`, tier: null, provider: 'routerplus' },
      },
    },
    providers: {
      routerplus: {
        displayName: 'RouterPlus',
        api: 'openai-completions',
        apiKeyEnv: 'ROUTERPLUS_KEY',
        baseURL: `http://127.0.0.1:${port}/t/rp/v1`,
        models: [{ id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5' }],
      },
    },
  })

  await postJson(`${origin}/__openrouter-plus/server-tools/config`, {
    provider: 'routerplus',
    serverTools: { default: [], parameters: { 'tako:search': { max_uses: 2 } } },
  })
  assert.equal((await postJson(`${origin}/__openrouter-plus/server-tools`, {
    session: 'sess-rp',
    provider: 'routerplus',
    tools: ['tako:search'],
  })).status, 200)
  const routed = await postJson(`${origin}/__openrouter-plus/routerplus/routing`, {
    session: 'sess-rp',
    model: 'claude-haiku-4-5',
    preset: 'nofallback',
    maxPrice: { prompt: 2, completion: 8 },
  })
  assert.equal(routed.status, 200)

  const response = await fetch(`${origin}/t/rp/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer rp-key' },
    body: JSON.stringify({
      model: 'claude-haiku-4-5',
      prompt_cache_key: 'sess-rp',
      messages: [{ role: 'user', content: 'hi' }],
    }),
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-oorp-provider'), 'routerplus')
  assert.equal(response.headers.get('x-oorp-preset'), 'nofallback')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].headers['x-session-id'], 'sess-rp', 'the relay supplies RouterPlus cache affinity')
  assert.deepEqual(seen[0].body.provider, { allow_fallbacks: false, max_price: { prompt: 2, completion: 8 } })
  assert.deepEqual(seen[0].body.tools, [{ type: 'tako:search', parameters: { max_uses: 2 } }])

  let row
  await waitFor(async () => {
    const status = await (await fetch(`${origin}/__openrouter-plus/status`)).json()
    row = status.metrics.recent.find((entry) => entry.sessionId === 'sess-rp')
    return row !== undefined
  })
  assert.ok(row, 'the request is recorded with its Session')
  assert.equal(row.provider, 'routerplus')
  assert.equal(row.providerName, 'anthropic')
  assert.equal(row.attempts, 2)
  assert.equal(row.routeRole, 'fallback')
  assert.deepEqual(row.droppedParams, ['seed', 'store'])
  assert.equal(row.remainingRpm, 99)
  assert.equal(row.remainingTpm, 1000)
  assert.equal(row.serverToolCalls, 1)
  assert.equal(row.costUsd, 0.0001)
  assert.equal(row.billingSource, 'house')
  assert.equal(row.inferenceCostUsd, 0.0001)
  assert.equal(generationHits, 1, 'multiple attempts trigger the generation audit')

  // A provider pin subsumes sort/max_price: only the pinned provider and no fallback ride.
  await postJson(`${origin}/__openrouter-plus/routerplus/routing`, {
    session: 'sess-rp',
    model: 'claude-haiku-4-5',
    pin: 'anthropic',
  })
  const pinned = await fetch(`${origin}/t/rp/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer rp-key' },
    body: JSON.stringify({
      model: 'claude-haiku-4-5',
      prompt_cache_key: 'sess-rp',
      messages: [{ role: 'user', content: 'hi again' }],
    }),
  })
  assert.equal(pinned.status, 200)
  assert.equal(seen.length, 2)
  assert.deepEqual(seen[1].body.provider, { only: ['anthropic'], allow_fallbacks: false })
  await waitFor(() => generationHits === 2)
})

test('a provider switch keeps the target that owns the attached route', async (t) => {
  const port = await freePort()
  const { origin, editor } = await bootEditorPlugin(t, {
    port,
    config: {
      targets: {
        first: { upstream: 'https://api.routerplus.com/v1', tier: null, provider: 'openrouter' },
        second: { upstream: 'https://api.routerplus.com/v1', tier: null, provider: 'openrouter' },
      },
    },
    providers: {
      routerplus: {
        displayName: 'RouterPlus',
        api: 'openai-completions',
        baseURL: `http://127.0.0.1:${port}/t/second/v1`,
        models: [],
      },
    },
  })
  const attached = await postJson(`${origin}/__openrouter-plus/routes/attach`, {
    route: 'routerplus',
    provider: 'routerplus',
  })
  assert.equal(attached.status, 200)
  const body = await attached.json()
  assert.equal(body.target.id, 'second')
  assert.equal(body.target.provider, 'routerplus')
  assert.equal(editor.rows[0].entry.options.config.targets.first.provider, 'openrouter', 'the other target is untouched')
  assert.equal(editor.rows[0].entry.options.config.targets.second.provider, 'routerplus')
})

test('an omitted provider on /providers keeps the legacy OpenRouter listing', async (t) => {
  const upstreamPort = await freePort()
  let hits = 0
  const upstream = http.createServer((req, res) => {
    if (req.url === '/v1/models/a/b/endpoints') {
      hits += 1
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: {
          endpoints: [{
            tag: 'acme/fp8',
            provider_name: 'Acme',
            quantization: 'fp8',
            pricing: { prompt: '0.000001', completion: '0.000002' },
          }],
        },
      }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
  })
  const origin = await bootPlugin(t, {
    provider: 'routerplus',
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
  })
  const answer = await (await fetch(`${origin}/__openrouter-plus/providers?model=a/b`)).json()
  assert.equal(answer.provider, 'openrouter')
  assert.equal(answer.providers[0].tag, 'acme/fp8')
  assert.equal(hits, 1)
})

test('a relay-backed row with a missing target never spends its key on the global upstream', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  /** @type {string | undefined} */
  let seenAuthorization
  const upstream = http.createServer((req, res) => {
    seenAuthorization = req.headers.authorization
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
  })
  const editor = createFakeEditor([
    ownRow({ host: '127.0.0.1', port, upstream: `http://127.0.0.1:${upstreamPort}/v1` }),
    piAiRow({
      dangling: {
        api: 'openai-completions',
        apiKeyEnv: 'DANGLING_KEY',
        baseURL: `http://127.0.0.1:${port}/t/missing/v1`,
        models: [],
      },
    }),
  ])
  const { ctx, dispose } = createFakeContext({ configEditor: editor })
  t.after(dispose)
  const realGet = ctx.get
  ctx.get = (name) => (name === 'credentials'
    ? { resolve: async (ref) => (ref === 'DANGLING_KEY' ? { value: 'sk-dangling' } : undefined) }
    : realGet(name))
  apply(ctx, editor.rows[0].entry.options.config)
  const origin = `http://127.0.0.1:${port}`
  await waitFor(async () => {
    try {
      return (await fetch(`${origin}/__openrouter-plus/health`)).ok
    } catch {
      return false
    }
  })
  const answer = await (await fetch(`${origin}/__openrouter-plus/server-tools?session=s1`)).json()
  assert.equal(answer.ok, true)
  assert.match(answer.catalogError, /401/)
  assert.equal(seenAuthorization, undefined, 'no credential is sent without a registered target')
})

test('session usage sums the base session and every subagent below it', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  const costs = {
    'm/parent': { prompt: 100, completion: 20, cost: 0.3 },
    'm/child': { prompt: 200, completion: 40, cost: 0.05 },
    'm/grand': { prompt: 300, completion: 60, cost: 0.02 },
    'm/fork': { prompt: 400, completion: 80, cost: 0.07 },
    'm/empty': { prompt: 500, completion: 100, cost: 0.03 },
    'm/other': { prompt: 600, completion: 120, cost: 0.11 },
  }
  const upstream = http.createServer(async (req, res) => {
    const raw = await readRequestBody(req)
    const body = JSON.parse(raw.toString('utf8'))
    const entry = costs[body.model] ?? { prompt: 1, completion: 1, cost: 0 }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'gen-' + body.model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: entry.prompt,
        completion_tokens: entry.completion,
        total_tokens: entry.prompt + entry.completion,
        cost: entry.cost,
      },
    }))
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
  })

  const { origin, ctx } = await bootEditorPlugin(t, {
    port,
    config: { targets: { up: { upstream: `http://127.0.0.1:${upstreamPort}/v1`, tier: null } } },
  })
  const headers = {
    parent: { id: 'parent' },
    child: { id: 'child', parentSession: 'parent', origin: 'subagent' },
    grandchild: { id: 'grandchild', parentSession: 'child', origin: 'subagent' },
    fork: { id: 'fork', parentSession: 'parent' },
    empty: { id: 'empty' },
    emptyChild: { id: 'emptyChild', parentSession: 'empty', origin: 'subagent' },
    other: { id: 'other' },
  }
  const realGet = ctx.get
  ctx.get = (name) => {
    if (name === 'sessionQuery') {
      return { listSessions: async () => Object.values(headers).map((header) => ({ header })) }
    }
    if (name === 'sessions') {
      return {
        get: (id) => (headers[id] === undefined ? undefined : { header: headers[id] }),
        list: () => [],
      }
    }
    if (name === 'subagents') {
      return {
        listDescendants: async () => [
          { kind: 'child', id: 'child', label: 'Explore files', name: 'explorer' },
          { kind: 'child', id: 'grandchild', label: 'Grand review', name: 'grand-reviewer' },
          { kind: 'child', id: 'emptyChild', label: 'Empty scout', name: 'empty-scout' },
          { kind: 'diagnostic', id: 'broken' },
        ],
      }
    }
    return realGet(name)
  }

  const send = async (session, model) => {
    const response = await fetch(`${origin}/t/up/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session-id': session },
      body: JSON.stringify({ model, messages: [] }),
    })
    assert.equal(response.status, 200)
    await response.text()
  }
  await send('parent', 'm/parent')
  await send('child', 'm/child')
  await send('grandchild', 'm/grand')
  await send('fork', 'm/fork')
  await send('emptyChild', 'm/empty')
  await send('other', 'm/other')

  const usageUrl = `${origin}/__openrouter-plus/session-usage`
  await waitFor(async () => {
    const answer = await (await fetch(`${usageUrl}?session=parent`)).json()
    return answer.total?.requests === 3
  })

  const parent = await (await fetch(`${usageUrl}?session=parent`)).json()
  assert.deepEqual(parent.own, { requests: 1, promptTokens: 100, completionTokens: 20, costUsd: 0.3 })
  assert.deepEqual(parent.subagents, { sessions: 2, requests: 2, promptTokens: 500, completionTokens: 100, costUsd: 0.07 })
  assert.deepEqual(parent.total, { requests: 3, promptTokens: 600, completionTokens: 120, costUsd: 0.37 })
  assert.deepEqual(
    parent.subagentSessions.map((row) => [row.session, row.costUsd, row.requests, row.promptTokens, row.completionTokens, row.title, row.name]),
    [
      ['child', 0.05, 1, 200, 40, 'Explore files', 'explorer'],
      ['grandchild', 0.02, 1, 300, 60, 'Grand review', 'grand-reviewer'],
    ],
    'billed subagent sessions carry their catalog title and name, most expensive first',
  )

  const child = await (await fetch(`${usageUrl}?session=child`)).json()
  assert.deepEqual(child.own, { requests: 1, promptTokens: 200, completionTokens: 40, costUsd: 0.05 })
  assert.deepEqual(child.subagents, { sessions: 1, requests: 1, promptTokens: 300, completionTokens: 60, costUsd: 0.02 })
  assert.deepEqual(child.total, { requests: 2, promptTokens: 500, completionTokens: 100, costUsd: 0.07 })

  const grandchild = await (await fetch(`${usageUrl}?session=grandchild`)).json()
  assert.deepEqual(grandchild.own, { requests: 1, promptTokens: 300, completionTokens: 60, costUsd: 0.02 })
  assert.deepEqual(grandchild.subagents, { sessions: 0, requests: 0, promptTokens: 0, completionTokens: 0, costUsd: 0 })

  const fork = await (await fetch(`${usageUrl}?session=fork`)).json()
  assert.deepEqual(fork.total, { requests: 1, promptTokens: 400, completionTokens: 80, costUsd: 0.07 })
  assert.equal(parent.total.costUsd, 0.37, 'an ordinary fork with a parent id is not rolled into the parent')

  const empty = await (await fetch(`${usageUrl}?session=empty`)).json()
  assert.deepEqual(empty.own, { requests: 0, promptTokens: 0, completionTokens: 0, costUsd: 0 })
  assert.deepEqual(empty.total, { requests: 1, promptTokens: 500, completionTokens: 100, costUsd: 0.03 })

  const unknown = await (await fetch(`${usageUrl}?session=never-seen`)).json()
  assert.equal(unknown.ok, true)
  assert.equal(unknown.total.requests, 0)
  assert.deepEqual(unknown.turns, [])

  assert.equal((await fetch(`${usageUrl}`)).status, 400)
  assert.equal((await fetch(`${usageUrl}?session=parent`, {
    method: 'POST',
    headers: { 'x-oorp-client': 'web' },
  })).status, 405)
})

test('assistant message ids receive the billed call cost and turn totals add steps', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  const usageByModel = {
    'm/step': { prompt: 150, completion: 30, cached: 50, cost: 0.0004 },
    'm/tool': { prompt: 200, completion: 40, cached: 0, cost: 0.001 },
    'm/early': { prompt: 10, completion: 5, cached: 0, cost: 0.0007 },
  }
  const upstream = http.createServer(async (req, res) => {
    const body = JSON.parse((await readRequestBody(req)).toString('utf8'))
    const entry = usageByModel[body.model] ?? { prompt: 1, completion: 1, cached: 0, cost: 0 }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'gen-' + body.model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: entry.prompt,
        completion_tokens: entry.completion,
        total_tokens: entry.prompt + entry.completion,
        prompt_tokens_details: { cached_tokens: entry.cached },
        cost: entry.cost,
      },
    }))
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
  })

  const { origin, ctx, listeners } = await bootEditorPlugin(t, {
    port,
    config: { targets: { up: { upstream: `http://127.0.0.1:${upstreamPort}/v1`, tier: null } } },
  })
  const handler = (listeners.get('session/event') ?? [])[0]
  assert.equal(typeof handler, 'function', 'the Host subscribes to session events')
  const statusUrl = `${origin}/__openrouter-plus/status`
  const usageUrl = `${origin}/__openrouter-plus/session-usage?session=sess-msg`

  const send = async (model) => {
    const response = await fetch(`${origin}/t/up/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session-id': 'sess-msg' },
      body: JSON.stringify({ model, messages: [] }),
    })
    assert.equal(response.status, 200)
    await response.text()
    await waitFor(async () => (await (await fetch(statusUrl)).json()).metrics.recent.some((row) => row.sessionId === 'sess-msg' && row.model === model))
  }
  const assistantMessage = (messageId, turn, step, usage) => handler(
    { id: 'sess-msg' },
    { type: 'assistant/message', time: Date.now(), data: { turn, step, message: { id: messageId }, usage } },
  )

  await send('m/step')
  assistantMessage('msg-1', 1, 1, { inputTokens: 100, cacheReadTokens: 50, outputTokens: 30, totalTokens: 180 })
  await waitFor(async () => (await (await fetch(usageUrl)).json()).turns.length === 1)
  let answer = await (await fetch(usageUrl)).json()
  assert.deepEqual(answer.turns, [
    { turn: 1, requests: 1, promptTokens: 150, completionTokens: 30, costUsd: 0.0004 },
  ])

  await send('m/tool')
  assistantMessage('msg-2', 1, 2, { inputTokens: 200, outputTokens: 40, totalTokens: 240 })
  await waitFor(async () => (await (await fetch(usageUrl)).json()).turns[0]?.requests === 2)
  answer = await (await fetch(usageUrl)).json()
  assert.deepEqual(answer.turns, [
    { turn: 1, requests: 2, promptTokens: 350, completionTokens: 70, costUsd: 0.0014 },
  ], 'two model steps in one response add to that turn')

  assistantMessage('msg-unmatched', 2, 1, { inputTokens: 1, outputTokens: 999, totalTokens: 1000 })
  answer = await (await fetch(usageUrl)).json()
  assert.equal(answer.turns.some((row) => row.turn === 2), false, 'different token usage never attaches a bill')

  /* A message event may be delivered before the relay records the completed call. */
  assistantMessage('msg-early', 5, 1, { inputTokens: 10, outputTokens: 5, totalTokens: 15 })
  await send('m/early')
  await waitFor(async () => (await (await fetch(usageUrl)).json()).turns.some((row) => row.turn === 5))
  answer = await (await fetch(usageUrl)).json()
  assert.deepEqual(answer.turns.find((row) => row.turn === 5), {
    turn: 5, requests: 1, promptTokens: 10, completionTokens: 5, costUsd: 0.0007,
  })

  const ledgerPath = join(process.env.DSH_HOME, 'storages', 'dsh-openrouter-plus', 'message-costs.json')
  await waitFor(async () => {
    try {
      const { readMessageCostStoreSync } = await import('../lib/message-costs.js')
      const ledger = readMessageCostStoreSync(ledgerPath)
      return ledger !== null && ledger.messages.some((row) => row.id === 'msg-1')
    } catch {
      return false
    }
  })
  const { readMessageCostStoreSync } = await import('../lib/message-costs.js')
  const ledger = readMessageCostStoreSync(ledgerPath)
  const first = ledger.messages.find((row) => row.id === 'msg-1')
  assert.equal(first.session, 'sess-msg')
  assert.equal(first.turn, 1)
  assert.equal(first.costUsd, 0.0004)
  assert.equal(first.cacheReadTokens, 50, 'the ledger keeps cache read tokens for call detail')

  const turnUrl = `${origin}/__openrouter-plus/turn-cost`
  const detail = await (await fetch(`${turnUrl}?session=sess-msg&turn=1`)).json()
  assert.equal(detail.ok, true)
  assert.equal(detail.turn, 1)
  assert.deepEqual(detail.total, {
    requests: 2, promptTokens: 350, completionTokens: 70,
    cacheReadTokens: 50, cacheWriteTokens: 0, reasoningTokens: 0, costUsd: 0.0014,
  })
  assert.deepEqual(detail.models.map((row) => [row.model, row.requests, row.promptTokens, row.completionTokens, row.cacheReadTokens, row.costUsd]), [
    ['m/tool', 1, 200, 40, 0, 0.001],
    ['m/step', 1, 150, 30, 50, 0.0004],
  ], 'models are listed most expensive first')
  assert.equal(detail.calls.length, 2)
  assert.deepEqual(detail.calls.map((row) => row.model), ['m/step', 'm/tool'], 'calls keep chronological order')
  assert.equal(detail.calls[0].cacheReadTokens, 50)
  assert.equal(typeof detail.calls[0].at, 'number')
  const noTurn = await (await fetch(`${turnUrl}?session=sess-msg&turn=99`)).json()
  assert.equal(noTurn.total.requests, 0)
  assert.deepEqual(noTurn.models, [])
  assert.deepEqual(noTurn.calls, [])
  assert.equal((await fetch(`${turnUrl}?session=sess-msg&turn=-1`)).status, 400)
  assert.equal((await fetch(`${turnUrl}?session=sess-msg&turn=x`)).status, 400)
  assert.equal((await fetch(`${turnUrl}?session=sess-msg`)).status, 400)
  assert.equal((await fetch(`${turnUrl}?session=sess-msg&turn=1`, {
    method: 'POST', headers: { 'x-oorp-client': 'web' },
  })).status, 405)
})

test('a RouterPlus Pass call shows its inference cost in session usage', async (t) => {
  const port = await freePort()
  const upstreamPort = await freePort()
  const upstream = http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      await readRequestBody(req)
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-request-id': 'req-pass',
        'x-tm-provider': 'anthropic',
        'x-tm-attempts': '1',
      })
      res.end(JSON.stringify({
        id: 'chatcmpl-pass',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0 },
      }))
      return
    }
    if (req.method === 'GET' && req.url === '/v1/generation?id=req-pass') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        request_id: 'req-pass',
        attempts: [{
          attempt: 1, deployment: 'anthropic', model: 'm', outcome: 'completed',
          cost_usd: 0, billing_source: 'house', inference_cost_usd: 0.0042,
          tokens: { input: 10, cached: 0, cache_write: 0, output: 5, reasoning: 0 },
        }],
      }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolve) => upstream.listen(upstreamPort, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise((resolve) => {
      upstream.closeAllConnections?.()
      upstream.close(() => resolve(undefined))
    })
  })

  const { origin } = await bootEditorPlugin(t, {
    port,
    config: {
      targets: {
        rp: { upstream: `http://127.0.0.1:${upstreamPort}/v1`, tier: null, provider: 'routerplus' },
      },
    },
    providers: {
      routerplus: {
        displayName: 'RouterPlus',
        api: 'openai-completions',
        apiKeyEnv: 'ROUTERPLUS_KEY',
        baseURL: `http://127.0.0.1:${port}/t/rp/v1`,
        models: [{ id: 'm', name: 'M' }],
      },
    },
  })

  const response = await fetch(`${origin}/t/rp/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-key', 'x-session-id': 'sess-pass' },
    body: JSON.stringify({ model: 'm', messages: [] }),
  })
  assert.equal(response.status, 200)
  await response.text()

  let row
  await waitFor(async () => {
    const status = await (await fetch(`${origin}/__openrouter-plus/status`)).json()
    row = status.metrics.recent.find((entry) => entry.sessionId === 'sess-pass')
    return row !== undefined && row.inferenceCostUsd === 0.0042
  })
  assert.equal(row.costUsd, 0, 'RouterPlus Pass charges nothing')
  assert.equal(row.billingSource, 'house')
  assert.equal(row.inferenceCostUsd, 0.0042)

  let answer
  await waitFor(async () => {
    answer = await (await fetch(`${origin}/__openrouter-plus/session-usage?session=sess-pass`)).json()
    return answer.own.costUsd === 0.0042
  })
  assert.equal(answer.own.costUsd, 0.0042, 'the Session total shows the inference value instead of $0.00')
  assert.equal(answer.total.costUsd, 0.0042)
})
