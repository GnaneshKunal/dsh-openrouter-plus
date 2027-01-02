import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * The browser half is a loader registration, not an ES module export, so the test
 * stands in for `window.__ModuleLoader__`, captures the definition and calls the
 * factory with a React stub. Only the pure payload readers are exercised: they are
 * where a relay/client version skew has to be absorbed instead of thrown.
 */
const captured = []
globalThis.window = { __ModuleLoader__: { load: (definition) => captured.push(definition) } }

await import('../client.js')

assert.equal(captured.length, 1)
const definition = captured[0]
assert.equal(definition.id, 'dsh-openrouter-plus')

class ReactComponent {
  constructor(props) {
    this.props = props
  }
  setState() {}
}
const reactStub = {
  Component: ReactComponent,
  /* Elements, not null: the settings rows are returned as plain React trees, and a test that
     executes them has to be able to read the text and the props back. Nothing here reconciles
     or invokes a component, so no hooks run through this stub. */
  createElement: (type, props, ...children) => ({
    type,
    props: props === null || props === undefined ? {} : props,
    children,
  }),
  /* React's own contract: a function initial value is a lazy initialiser, called once.
     The page seeds itself that way (`useState(readCachedStatus)`), and a stub that returned
     the function itself would make a render test read a function where it expects a
     snapshot. */
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
  useEffect: () => {},
  useRef: (value) => ({ current: value }),
  useMemo: (factory) => factory(),
  useCallback: (callback) => callback,
}
const module = definition.factory((id) => {
  assert.equal(id, 'react')
  return reactStub
})
const {
  normalizeMounts,
  PageBody,
  normalizePrecisionTable,
  normalizePresetTable,
  normalizePresetState,
  normalizeUsageRecent,
  normalizeUsageStatus,
  normalizeSessionUsage,
  normalizeTurnUsage,
  sessionCostSummary,
  turnCostSummary,
  turnNumberOf,
  turnCostRow,
  pinnedMounts,
  presetFromLegacyTier,
  /* The chip's three facets: the readers behind them, and the two dictionaries a new key
     has to land in together. */
  baseModelId,
  chipBadgeLabel,
  chipBadgeParts,
  chipFacetRows,
  chipPaneAfterKey,
  chipPaneRoot,
  chipPanes,
  chipRootCells,
  openRouterPresetSlug,
  dictionaries,
  normalizePrecisionState,
  normalizeProviderList,
  normalizeProviderPin,
  normalizeProviderState,
  pinnedProviderLabel,
  precisionClearBody,
  precisionDefaultControls,
  precisionFloorOf,
  precisionFloors,
  precisionPostBody,
  precisionShortLabel,
  precisionWireLevels,
  providerHint,
  readProviderList,
  normalizeProviderSort,
  nextProviderList,
  providerMatchesQuery,
  providerPaneHint,
  providerSorts,
  sortProviderTags,
  providerFacts,
  providerFactsPayload,
  providerDefaults,
  /* The page keeps its last good answer for the next mount, so the readers are pinned
     with the storage they tolerate: a tab that loses its first poll still paints. */
  readCachedStatus,
  writeCachedStatus,
  readCachedFacts,
  writeCachedFacts,
  clearCachedFacts,
  readCachedBody,
  writeCachedBody,
  readCachedTab,
  writeCachedTab,
  usdHeadline,
  costBarWidth,
  storageKeys,
  settingsTabIds,
  providerPinForModel,
  providerPrecisions,
  providerTiers,
  normalizeToolsState,
  normalizeToolDescriptor,
  toolsCellValue,
  toolsFacetRows,
  toolsPostBody,
  toolApiFormatOf,
  toolSupportsApi,
  toolParamFields,
  toolParamText,
  toolParamList,
  normalizeServerToolsDraft,
  toolParamControl,
  serverToolsRows,
  ServerToolsPanel,
  TierChip, ProviderRouteStrip, normalizeTargets, providerKindForRoute,
  normalizeRouterPlusRoutingState, routerPlusRootCells, routerPlusChipReadable, routerPlusRoutingRows,
  routerPlusRoutingBody, routerPlusBadgeParts, parseMaxPriceInputs, toolsQuery, toolsConfigBody,
} = module.__test

/**
 * A `t()` over the real English (or Chinese) dictionary, failing loud on a key the
 * dictionaries do not carry: a missing key renders its own name in the chip, which is the
 * bug these tests exist to prevent rather than reproduce.
 */
const translate = (dictionary) => (key, vars) => {
  const template = dictionary[key]
  assert.equal(typeof template, 'string', 'no dictionary entry for ' + key)
  return template.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(vars || {}, name) ? String(vars[name]) : match,
  )
}
const en = translate(dictionaries.en)
const zh = translate(dictionaries.zh)

/** Every string in a tree the React stub built. */
const elementText = (node) => {
  if (node === null || node === undefined || node === false) return []
  if (typeof node === 'string') return [node]
  if (Array.isArray(node)) return node.flatMap(elementText)
  return elementText(node.children)
}

/** The first element a predicate accepts, or null. */
const findElementWhere = (node, accept) => {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElementWhere(child, accept)
      if (found !== null) return found
    }
    return null
  }
  if (accept(node)) return node
  return findElementWhere(node.children, accept)
}

/** The first element of a given tag in a tree, or null. */
const findElement = (node, type) => {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type)
      if (found !== null) return found
    }
    return null
  }
  if (node.type === type) return node
  return findElement(node.children, type)
}

/** The preset ids the tier facet lists, inherit excluded. */
const PRESET_ROWS = [
  'none',
  'standard',
  'fastest',
  'fastest-standard',
  'cheapest',
  'flex',
  'priority',
  'ultra',
  'floor',
]

test('a preset id or a tier name both name a preset', () => {
  assert.equal(presetFromLegacyTier('cheapest'), 'cheapest')
  assert.equal(presetFromLegacyTier('fastest-standard'), 'fastest-standard')
  assert.equal(presetFromLegacyTier('FAST'), 'priority')
  assert.equal(presetFromLegacyTier('priority'), 'priority')
  assert.equal(presetFromLegacyTier('auto'), 'none')
  assert.equal(presetFromLegacyTier('scale'), 'none')
  assert.equal(presetFromLegacyTier('default'), 'standard')
  assert.equal(presetFromLegacyTier(null), null)
  assert.equal(presetFromLegacyTier('nonsense'), null)
})

test('the settings table degrades to the built-in list instead of throwing', () => {
  const modern = normalizePresetTable({
    default: 'cheapest',
    presets: ['none', 'cheapest', 'floor'],
  })
  assert.deepEqual(modern, { presets: ['none', 'cheapest', 'floor'], default: 'cheapest' })

  // A relay from before presets answers `{ default, tiers }` and has no `presets` key.
  const legacy = normalizePresetTable({ default: 'flex', tiers: ['auto', 'flex'] })
  assert.deepEqual(legacy.presets, [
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
  assert.equal(legacy.default, 'flex')

  for (const junk of [null, undefined, 'x', 42, {}, { presets: 'nope' }, { presets: [] }]) {
    const table = normalizePresetTable(junk)
    assert.equal(table.presets.length, 9)
    assert.equal(table.default, 'none')
  }

  // An id this client cannot label must not reach a menu that would render blank.
  assert.deepEqual(normalizePresetTable({ presets: ['future-preset'] }).presets.length, 9)
  // A default outside the advertised list falls back to a preset that is in it.
  const narrowed = normalizePresetTable({ default: 'ultra', presets: ['none', 'floor'] })
  assert.equal(narrowed.default, 'none')
})

test('the default precision table is offered only when the Host carries it', () => {
  /* A Host from before the preference has no field: no control, because its write would
     404. That is the same gate the provider-facts sort follows. */
  for (const absent of [undefined, null, 'eight-bit-up', 42, []]) {
    assert.equal(normalizePrecisionTable(absent), null)
  }

  const modern = normalizePrecisionTable({
    default: { floor: 'eight-bit-up', includeUnknown: false },
    floors: ['any', 'no-four-bit', 'eight-bit-up', 'full-width'],
  })
  assert.deepEqual(modern, {
    floors: ['any', 'no-four-bit', 'eight-bit-up', 'full-width'],
    default: { floor: 'eight-bit-up', includeUnknown: false },
  })

  // A missing boolean takes the floor's own default, which is what the relay stores.
  assert.equal(normalizePrecisionTable({ default: { floor: 'no-four-bit' } }).default.includeUnknown, true)
  assert.equal(normalizePrecisionTable({ default: { floor: 'full-width' } }).default.includeUnknown, false)
  assert.equal(normalizePrecisionTable({ default: { floor: 'any' } }).default.includeUnknown, false)

  // A misspelled default reads as `any` rather than blanking the picker, and stays
  // selectable even when the Host's own list did not name it.
  const stray = normalizePrecisionTable({ default: { floor: 'turbo' }, floors: ['full-width'] })
  assert.equal(stray.default.floor, 'any')
  assert.deepEqual(stray.floors, ['any', 'full-width'])

  // Junk in the list falls back to the shipped four, and a repeated id appears once.
  assert.deepEqual(normalizePrecisionTable({ floors: [1, 'nope'] }).floors, precisionFloors.slice())
  assert.deepEqual(
    normalizePrecisionTable({ floors: ['full-width', 'full-width', 'any'] }).floors,
    ['full-width', 'any'],
  )
})

test('the settings page offers a profile tier default for new sessions', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  // The settings picker must write the profile preference, not the Session-only route.
  assert.match(source, /CONTROL_PREFIX \+ '\/tier\/default'/)
  assert.match(source, /body: JSON\.stringify\(\{ preset: preset \}\)/)
  assert.match(source, /const presetTable = normalizePresetTable\(targetsData\.tier\)/)
  assert.match(source, /onChange: runDefaultPreset/)
  assert.match(source, /providers\.defaultTierCaption/)
  assert.match(source, /providers\.defaultTierHint/)
  assert.match(source, /providers\.defaultTierAria/)
  assert.match(en('providers.defaultTierCaption'), /new sessions/i)
  assert.match(en('providers.defaultTierHint'), /composer/i)
})

test('the settings page sets the floor new sessions inherit, not just one session', async () => {
  /* The profile route is the whole point of the control: a chip-shaped `POST /precision`
     would set the floor for one conversation and leave every new Session on `any`, which
     is the bug this setting exists to stop repeating by hand. */
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /CONTROL_PREFIX \+ '\/precision\/default'/)
  assert.match(source, /precision: normalizePrecisionTable\(payload\.precision\)/)
  assert.match(source, /providers\.defaultPrecisionCaption/)
  assert.match(source, /runDefaultPrecision/)
})

test('the precision-default rows execute for a floor other than any', () => {
  /* The regression this pins: the wire-levels line named `precisionWireLevels` — the
     `__test` export key — instead of the module constant. Nothing executed the row, so CI
     stayed green until the first successful save of a real floor re-read `/targets`, at
     which point PageBoundary replaced the whole page with its error card. */
  const table = {
    floors: [...precisionFloors],
    default: { floor: 'eight-bit-up', includeUnknown: false },
  }
  const calls = []
  const controls = precisionDefaultControls(en, {
    table: table,
    busy: false,
    onChange: (choice) => calls.push(choice),
  })
  assert.ok(controls !== null, 'a Host that carries the table gets both rows')
  assert.ok(
    elementText(controls.choice).includes(en('providers.defaultPrecisionCaption')),
    'the row names the preference',
  )
  assert.ok(
    elementText(controls.choice).includes(
      en('precision.wireLevels', { levels: precisionWireLevels['eight-bit-up'].join(', ') }),
    ),
    'the selected floor states what it admits',
  )

  /* The picker is the `TierSelect` element, not a raw `<select>`: the tag is built inside
     that component when React renders it, which this stub deliberately does not do. Its props
     are the row's contract either way. */
  const select = findElementWhere(
    controls.choice,
    (element) =>
      Array.isArray(element.props.options) &&
      element.props.ariaLabel === en('providers.defaultPrecisionAria'),
  )
  assert.deepEqual(select.props.options.map((option) => option.value), [...precisionFloors])
  assert.equal(select.props.disabled, false)
  /* Picking a floor carries that floor's own unknown default, exactly like the chip's POST. */
  select.props.onChange('full-width')
  assert.deepEqual(calls.shift(), { floor: 'full-width', includeUnknown: false })

  const box = findElement(controls.unknown, 'input')
  assert.equal(box.props.type, 'checkbox')
  assert.equal(box.props.checked, false, 'the stored includeUnknown is what the box shows')
  assert.equal(box.props.disabled, false)
  box.props.onChange({ target: { checked: true } })
  assert.deepEqual(calls.shift(), { floor: 'eight-bit-up', includeUnknown: true })

  /* `any` sends no list: the box has nothing to append to, so it is off and disabled. */
  const anyControls = precisionDefaultControls(en, {
    table: Object.assign({}, table, { default: { floor: 'any', includeUnknown: true } }),
    busy: false,
    onChange: () => {},
  })
  assert.ok(elementText(anyControls.choice).includes(en('precision.row.any.hint')))
  const anyBox = findElement(anyControls.unknown, 'input')
  assert.equal(anyBox.props.checked, false)
  assert.equal(anyBox.props.disabled, true)

  /* A write in flight locks both rows; a Host without the table gets no rows at all. */
  const busyControls = precisionDefaultControls(en, { table: table, busy: true, onChange: () => {} })
  assert.equal(
    findElementWhere(
      busyControls.choice,
      (element) =>
        Array.isArray(element.props.options) &&
        element.props.ariaLabel === en('providers.defaultPrecisionAria'),
    ).props.disabled,
    true,
  )
  assert.equal(findElement(busyControls.unknown, 'input').props.disabled, true)
  assert.equal(precisionDefaultControls(en, null), null)
  assert.equal(precisionDefaultControls(en, { table: null, busy: false }), null)
})

test('the chip reads both answer shapes', () => {
  const modern = normalizePresetState({
    ok: true,
    preset: 'cheapest',
    chosen: 'cheapest',
    default: 'priority',
  })
  assert.deepEqual(modern, { chosen: 'cheapest', default: 'priority', preset: 'cheapest' })

  const inherited = normalizePresetState({ ok: true, preset: 'priority', chosen: null, default: 'priority' })
  assert.deepEqual(inherited, { chosen: null, default: 'priority', preset: 'priority' })

  // A tier-era relay answered `{ tier, chosen, default }` with raw tier names.
  const legacy = normalizePresetState({ ok: true, tier: 'fast', chosen: 'flex', default: 'auto' })
  assert.deepEqual(legacy, { chosen: 'flex', default: 'none', preset: 'priority' })

  const passthrough = normalizePresetState({ ok: true, tier: null, chosen: null, default: null })
  assert.deepEqual(passthrough, { chosen: null, default: 'none', preset: 'none' })

  for (const junk of [null, undefined, 'x', { ok: false }, { ok: true }]) {
    assert.equal(normalizePresetState(junk), null)
  }
})

test('one pinned row per outcome, aliases folded away', () => {
  // The shape `/status` reports: a path → tier-name map, including the older names the
  // relay still serves.
  const mounts = normalizeMounts(
    {
      '/ultrafast/v1': 'ultrafast',
      '/priority/v1': 'priority',
      '/default/v1': 'default',
      '/scale/v1': 'scale',
      '/flex/v1': 'flex',
      '/auto/v1': 'auto',
      '/fast/v1': 'fast',
      '/v1': null,
    },
    {},
  )
  const rows = pinnedMounts(mounts).map((row) => [row.preset, row.mount.path])
  assert.deepEqual(rows, [
    ['none', '/v1'],
    ['standard', '/default/v1'],
    ['flex', '/flex/v1'],
    ['priority', '/priority/v1'],
    ['ultra', '/ultrafast/v1'],
  ])

  // A relay that mounts only some tiers yields only those rows, in preset order.
  const partial = normalizeMounts({ '/flex/v1': 'flex', '/v1': null }, {})
  assert.deepEqual(
    pinnedMounts(partial).map((row) => row.preset),
    ['none', 'flex'],
  )

  // Each row carries the traffic counters of its mount, and nothing else.
  const counted = normalizeMounts({ '/flex/v1': 'flex' }, {
    flex: { multiplier: 0.5, requests: 3, promptTokens: 10, completionTokens: 5 },
  })
  assert.deepEqual(pinnedMounts(counted)[0].mount, {
    path: '/flex/v1',
    tier: 'flex',
    requests: 3,
    promptTokens: 10,
    completionTokens: 5,
  })
})

test('the control API is addressed on this page origin, never a port', () => {
  const { controlBase, controlUrl } = module.__test
  assert.equal(controlBase, '', 'the base is this document origin, not an absolute URL')
  assert.equal(controlUrl('/health'), '/__openrouter-plus/health')
  assert.equal(controlUrl('/tier?session=abc'), '/__openrouter-plus/tier?session=abc')
  assert.equal(controlUrl(''), '/__openrouter-plus')
})

test('the browser half names no loopback address or relay port', async () => {
  /* The failure this pins: a page served from another machine cannot resolve
     `127.0.0.1` to the Host, so any absolute loopback URL in the bundle is a bug
     that only shows up on a phone. */
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.equal(/127\.0\.0\.1/.test(source), false, 'no loopback literal')
  assert.equal(/\b879[1-4]\b/.test(source), false, 'no relay port')
  assert.equal(/localhost/.test(source), false, 'no localhost literal')
})

test('the page drops its own title and intro inside the Plugins frame', () => {
  /* The same body answers Settings → OpenRouter Plus and the bundle's Plugins page.
     Only the first frame is empty: the Settings shell supplies no copy of its own, so
     the page has to draw its own `h2` and intro line. The Plugins page draws the
     package title, its version and its `package.json` description above the body, so
     both would print twice. */
  const { pageChrome } = module.__test
  assert.deepEqual(pageChrome('settings'), { title: true, intro: true })
  assert.deepEqual(pageChrome(undefined), { title: true, intro: true }, 'the Settings seat is the default')
  assert.deepEqual(pageChrome('plugins'), { title: false, intro: false })
})

test('the page answers both the Settings nav and the bundle page', () => {
  /* `plugins.bundle.config` is keyed by the BUNDLE's package name — not the row id the
     patch declares (`openrouter-plus`) and not the locale namespace. A wrong key does not
     error: the seat renders nothing, and the plugin's card in Installed plugins keeps
     showing a version and an Uninstall button with nothing to configure. */
  const registrations = []
  const pending = []
  const ctx = {
    effect: (factory) => {
      const dispose = factory()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: {
      inject: (name, factory) => {
        pending.push({ name, factory })
        return () => {}
      },
      register: (entry, component) => {
        registrations.push({ entry, component })
        return () => {}
      },
    },
    inject: () => {},
  }

  module.apply(ctx)
  for (const { factory } of pending) factory()

  const byName = (name) => registrations.find((registration) => registration.entry.name === name)
  const section = byName('settings.section')
  assert.equal(section.entry.id, 'openrouter-plus')
  assert.equal(typeof section.component, 'function')

  const bundle = byName('plugins.bundle.config')
  assert.ok(bundle, 'the bundle page has no body without this registration')
  assert.equal(bundle.entry.key, 'dsh-openrouter-plus', 'keyed by the bundle package name')
  assert.equal(bundle.entry.key, definition.id, 'and the loader id is that same package')
  assert.equal(typeof bundle.component, 'function')

  /* Two registrations, two components: the seat travels as a prop, so the Plugins one
     must not be the Settings page handed over again without it. */
  assert.notEqual(bundle.component, section.component)
})

test('the Sync control is offered only on a provider row routed through the relay', async () => {
  /* The rule: the **Route through OpenRouter Plus** switch is on every `llm-pi-ai`
     card, and the live-model picker (button and panel alike) waits for that switch.
     Pinned structurally because the strip is a slot registration, not an export:
     two readers of one `canSyncModels` predicate cannot drift apart unnoticed. */
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /const canSyncModels = ticked && modelEndpoint !== '';/)
  const reads = source.match(/canSyncModels/g) || []
  assert.equal(reads.length, 3, 'one declaration, and the button plus the picker reading it')
  /* The pre-fix shape offered the button on any row with an endpoint. */
  assert.equal(/modelEndpoint === ''\s*\n\s*\? null/.test(source), false, 'no ungated button')
})

test('the sidebar card draws nothing unless the Host reports a usable status', () => {
  /* Each clause is a Host reality the card cannot explain in a sidebar footer, so
     `null` (render nothing) is the answer rather than a confident `$0.00`. */
  const base = {
    ok: true,
    bound: true,
    usageWidget: { enabled: true },
    metrics: { costUsd: 0, todayUsd: 0 },
  }
  assert.equal(normalizeUsageStatus(null), null)
  assert.equal(normalizeUsageStatus({ ...base, ok: false }), null, 'the Host reports a failure')
  assert.equal(normalizeUsageStatus({ ...base, bound: false }), null, 'the relay owns no socket')
  assert.equal(normalizeUsageStatus({ ...base, usageWidget: undefined }), null, 'a Host from before the flag')
  assert.equal(normalizeUsageStatus({ ...base, usageWidget: { enabled: false } }), null, 'the card is off')
  assert.equal(normalizeUsageStatus({ ...base, metrics: {} }), null, 'a Host from before the money fields')
  assert.equal(normalizeUsageStatus({ ...base, metrics: { costUsd: '0.5' } }), null, 'a non-number is not cost')

  const usage = normalizeUsageStatus(base)
  assert.equal(usage.totalUsd, 0, 'a real zero is usable: the feature is present and the window is empty')
  assert.equal(usage.todayUsd, 0)
  /* A Host that reports the total without today: the card says "not reported" for the
     day rather than $0.00. */
  assert.equal(normalizeUsageStatus({ ...base, metrics: { costUsd: 0.5 } }).todayUsd, null)
})

test('the sidebar rollups keep their order and drop rows they cannot label', () => {
  const usage = normalizeUsageStatus({
    ok: true,
    bound: true,
    usageWidget: { enabled: true },
    metrics: {
      costUsd: 0.9,
      todayUsd: 0.4,
      byModel: [
        { model: 'a/model', requests: '3', promptTokens: 1, completionTokens: 2, cacheReadTokens: 4, cacheWriteTokens: 5, costUsd: 0.4 },
        { model: '', requests: 9, costUsd: 9 },
        null,
        { model: 'b/model', costUsd: null },
      ],
      byTier: {
        flex: { requests: 2, costUsd: 0.1, multiplier: 0.5 },
        priority: { requests: 1, costUsd: 0.3, multiplier: 2 },
        idle: { requests: 0, costUsd: 5, multiplier: 1 },
        broken: null,
      },
      recent: [],
    },
  })

  assert.deepEqual(usage.byModel.map((row) => row.model), ['a/model', 'b/model'])
  assert.equal(usage.byModel[0].promptTokens, 1, 'counts are numbers; a missing one defaults to 0')
  assert.equal(usage.byModel[0].cacheReadTokens, 4)
  assert.equal(usage.byModel[1].costUsd, null, 'a model row with no money stays null, not 0')
  /* Cost first, so the expensive preset is not lost at the bottom of a long list; a
     tier with no requests is not shown, because that bucket never carried traffic. */
  assert.deepEqual(usage.byTier.map((row) => row.tier), ['priority', 'flex'])
  assert.equal(usage.byTier[0].multiplier, 2)
})

test('a recent request keeps its raw cost fields, under either spelling', () => {
  /* The Host forwards the sniffer's camelCase view; a payload may also carry the wire's
     snake_case `cost_details`. Both are read, because the dialog must not say "not
     reported" for a field the payload actually carried. */
  const direct = normalizeUsageRecent({
    at: 1_700_000_000_000,
    tier: '',
    preset: 'flex',
    model: 'asked/model',
    servedModel: 'served/model',
    servedTier: 'flex',
    status: 200,
    ms: 12,
    streaming: true,
    promptTokens: 10,
    completionTokens: 5,
    cacheReadTokens: 2,
    cacheWriteTokens: 3,
    costUsd: null,
    upstreamCostUsd: 0.002,
    costDetails: { server_tool_cost: 0.001 },
    byok: true,
    genId: ' gen-abc ',
  })
  assert.equal(direct.costUsd, null, 'a failed or aborted call is not free')
  assert.equal(direct.upstreamCostUsd, 0.002)
  assert.equal(direct.toolCostUsd, 0.001, 'a snake_case detail key is understood')
  assert.equal(direct.byok, true)
  assert.equal(direct.genId, 'gen-abc', 'the id is trimmed')
  assert.equal(direct.tier, null, 'an empty tier is not a wire tier')
  assert.equal(direct.preset, 'flex')
  assert.equal(direct.servedModel, 'served/model')

  const wire = normalizeUsageRecent({ cost_details: { upstream_inference_completions_cost: 0.004 } })
  assert.equal(wire.completionCostUsd, 0.004)
  assert.equal(wire.upstreamCostUsd, null, 'a detail that was not reported stays null')
  assert.equal(wire.byok, false, 'only a real true opts the row into BYOK')
  assert.equal(normalizeUsageRecent(null), null)
  assert.equal(normalizeUsageRecent('nope'), null)
})

test('session usage keeps own, subagent, total and turn buckets', () => {
  const usage = normalizeSessionUsage({
    ok: true,
    session: 'base',
    own: { requests: 3, promptTokens: 600, completionTokens: 120, costUsd: 0.3 },
    subagents: { sessions: 2, requests: 3, promptTokens: 510, completionTokens: 101, costUsd: 0.07 },
    subagentSessions: [
      { session: 'child-1', title: ' Explore files ', name: ' explorer ', requests: 2, promptTokens: 500, completionTokens: 100, costUsd: 0.07, lastAt: 123 },
      { session: '', title: 'dropped', requests: 1, costUsd: 0.5 },
      { session: 'child-2', costUsd: 'bad', requests: 1 },
      { session: 'child-3', title: '', requests: 1, promptTokens: 10, completionTokens: 1, costUsd: 0 },
      null,
    ],
    total: { requests: 5, promptTokens: 1100, completionTokens: 220, costUsd: 0.37 },
    turns: [
      { turn: 1, requests: 2, promptTokens: 350, completionTokens: 70, costUsd: 0.0014 },
      { turn: -1, requests: 1, costUsd: 1 },
      { turn: 1.5, requests: 1, costUsd: 1 },
      { turn: 2, requests: 1, costUsd: 'bad' },
      null,
    ],
  })
  assert.equal(usage.session, 'base')
  assert.equal(usage.own.costUsd, 0.3)
  assert.equal(usage.subagents.sessions, 2)
  assert.equal(usage.subagents.costUsd, 0.07)
  assert.equal(usage.total.costUsd, 0.37)
  assert.deepEqual(usage.subagentSessions, [
    { session: 'child-1', title: 'Explore files', name: 'explorer', requests: 2, promptTokens: 500, completionTokens: 100, costUsd: 0.07, lastAt: 123 },
    { session: 'child-3', title: '', name: '', requests: 1, promptTokens: 10, completionTokens: 1, costUsd: 0, lastAt: null },
  ])
  assert.deepEqual(usage.turns, [
    { turn: 1, requests: 2, promptTokens: 350, completionTokens: 70, costUsd: 0.0014 },
  ])

  for (const junk of [
    null,
    {},
    { ok: false },
    { ok: true },
    { ok: true, session: 's', own: {}, subagents: {}, total: {} },
    { ok: true, session: 's', own: { requests: 1, costUsd: 0.1 }, subagents: {}, total: { requests: 1, costUsd: 0.1 } },
  ]) {
    assert.equal(normalizeSessionUsage(junk), null)
  }
})

test('turn usage keeps total, per-model buckets and per-call details', () => {
  const detail = normalizeTurnUsage({
    ok: true,
    session: 'base',
    turn: 2,
    total: { requests: 2, promptTokens: 350, completionTokens: 70, cacheReadTokens: 120, cacheWriteTokens: 5, reasoningTokens: 12, costUsd: 0.0014 },
    models: [
      { model: ' a/model ', requests: 2, promptTokens: 350, completionTokens: 70, cacheReadTokens: 120, cacheWriteTokens: 5, reasoningTokens: 12, costUsd: 0.0014 },
      { model: '', requests: 1, promptTokens: 5, completionTokens: 1, costUsd: 0 },
      { model: 'broken', requests: 1, costUsd: 'bad' },
      null,
    ],
    calls: [
      { at: 1700, model: 'a/model', promptTokens: 150, completionTokens: 30, cacheReadTokens: 20, reasoningTokens: 4, costUsd: 0.0005, providerName: ' DeepInfra ', servedTier: 'flex', preset: 'cheapest', cacheWriteTokens: 1 },
      { at: 1701, costUsd: 0.0009 },
      { at: 1702, costUsd: null },
      null,
    ],
  })
  assert.equal(detail.session, 'base')
  assert.equal(detail.turn, 2)
  assert.equal(detail.total.cacheReadTokens, 120)
  assert.equal(detail.total.reasoningTokens, 12)
  assert.equal(detail.models.length, 2)
  assert.equal(detail.models[0].model, 'a/model')
  assert.equal(detail.models[0].costUsd, 0.0014)
  assert.equal(detail.calls.length, 2)
  assert.equal(detail.calls[0].model, 'a/model')
  assert.equal(detail.calls[0].providerName, 'DeepInfra')
  assert.equal(detail.calls[0].servedTier, 'flex')
  assert.equal(detail.calls[0].at, 1700)
  assert.equal(detail.calls[1].model, '')
  assert.equal(detail.calls[1].promptTokens, 0)
  assert.equal(detail.calls[1].cacheReadTokens, 0)

  for (const junk of [
    null,
    {},
    { ok: false },
    { ok: true, session: 's', turn: -1, total: { costUsd: 0 } },
    { ok: true, session: 's', turn: 1.5, total: { costUsd: 0 } },
    { ok: true, session: '', turn: 1, total: { costUsd: 0 } },
    { ok: true, session: 's', turn: 1, total: {} },
  ]) {
    assert.equal(normalizeTurnUsage(junk), null)
  }
})

test('the session chip shows the combined total and names the subagent split', () => {
  const usage = normalizeSessionUsage({
    ok: true,
    session: 'base',
    own: { requests: 1, costUsd: 0.3 },
    subagents: { sessions: 2, requests: 2, costUsd: 0.07 },
    total: { requests: 3, costUsd: 0.37 },
    turns: [],
  })
  const summary = sessionCostSummary(en, usage)
  assert.equal(summary.label, 'Cost')
  assert.equal(summary.amount, '$0.37')
  assert.equal(summary.text, 'Cost $0.37')
  assert.equal(summary.hasSubagents, true)
  assert.match(summary.title, /Session cost \$0\.37/)
  assert.match(summary.title, /\$0\.30 this session/)
  assert.match(summary.title, /\$0\.07 across 2 subagent sessions/)

  const single = normalizeSessionUsage({
    ok: true, session: 'base', own: { requests: 1, costUsd: 0.3 },
    subagents: { sessions: 1, requests: 1, costUsd: 0.07 },
    total: { requests: 2, costUsd: 0.37 }, turns: [],
  })
  assert.match(sessionCostSummary(en, single).title, /1 subagent session\b/)

  const only = normalizeSessionUsage({
    ok: true, session: 'base', own: { requests: 1, costUsd: 0.3 },
    subagents: { sessions: 0, requests: 0, costUsd: 0 }, total: { requests: 1, costUsd: 0.3 }, turns: [],
  })
  assert.equal(sessionCostSummary(en, only).title, 'Session cost $0.30')
  assert.equal(sessionCostSummary(en, only).hasSubagents, false)

  const empty = normalizeSessionUsage({
    ok: true, session: 'new', own: { requests: 0, costUsd: 0 },
    subagents: { sessions: 0, requests: 0, costUsd: 0 }, total: { requests: 0, costUsd: 0 }, turns: [],
  })
  assert.equal(sessionCostSummary(en, empty), null, 'a fresh session draws no $0.00')
  assert.equal(sessionCostSummary(en, null), null)
  assert.equal(sessionCostSummary(zh, usage).label, '费用')
})

test('turn cost lines format one completed response and hide missing turns', () => {
  const row = { turn: 1, requests: 2, promptTokens: 350, completionTokens: 70, costUsd: 0.0014 }
  const summary = turnCostSummary(en, row)
  assert.equal(summary.label, 'Response cost')
  assert.equal(summary.amount, '$0.0014')
  assert.equal(summary.text, 'Response cost $0.0014')
  assert.equal(summary.title, 'Relay-billed cost for this response across 2 model calls')
  assert.equal(turnCostSummary(en, { ...row, requests: 1 }).title, 'Relay-billed cost for this response across 1 model call')
  assert.equal(turnCostSummary(en, null), null)
  assert.equal(turnCostSummary(en, { ...row, requests: 0, costUsd: 0 }), null)
  assert.equal(turnCostSummary(zh, row).label, '本轮费用')
  assert.equal(turnNumberOf({ turn: 7, status: 'closed' }), 7, 'the slot hands over a TurnLocation')
  assert.equal(turnNumberOf(7), 7)
  assert.equal(turnNumberOf(undefined), null)
  const feed = normalizeSessionUsage({
    ok: true, session: 's', own: { requests: 2, costUsd: 0.0014 }, subagents: { sessions: 0, requests: 0, costUsd: 0 },
    total: { requests: 2, costUsd: 0.0014 }, turns: [{ turn: 1, requests: 2, costUsd: 0.0014 }],
  })
  assert.deepEqual(turnCostRow(feed, { turn: 1, status: 'closed' }), { turn: 1, requests: 2, promptTokens: 0, completionTokens: 0, costUsd: 0.0014 })
  assert.equal(turnCostRow(feed, { turn: 2 }), null, 'a turn without mapped relayed calls draws nothing')
  assert.equal(turnCostRow(null, { turn: 1 }), null)
})

test('the header and response cost slots are registered', () => {
  const registrations = []
  const pending = []
  const ctx = {
    effect: (factory) => {
      const dispose = factory()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: {
      inject: (name, factory) => {
        pending.push({ name, factory })
        return () => {}
      },
      register: (entry, component) => {
        registrations.push({ entry, component })
        return () => {}
      },
    },
    inject: () => {},
  }
  module.apply(ctx)
  for (const { factory } of pending) factory()
  const header = registrations.find((item) => item.entry.name === 'conversation.session.header.actions')
  assert.equal(header.entry.id, 'openrouter-plus-session-cost')
  assert.equal(header.entry.order, -5, 'sits after the Agent Mode badge at order -10')
  assert.equal(typeof header.component, 'function')
  const tail = registrations.find((item) => item.entry.name === 'conversation.chat.turnTail')
  assert.equal(tail.entry.id, 'openrouter-plus-turn-cost')
  assert.equal(tail.entry.order, 10)
  assert.equal(typeof tail.component, 'function')
})

test('the collapsed badge composes the preset with the precision, and hides it for any', () => {
  /* One trigger, so the badge is the only place both choices meet. The trigger paints the two
     halves as separate spans — the preset in the primary tone, the floor in the caption tone,
     the way the model seat prints "model  effort" — and these are the strings those spans
     carry. The halves are glued by the row's own `gap`, so there is no punctuation between
     them: `any` must leave no separator and no trailing space behind. */
  const preset = 'Cheapest'
  const badge = (precision) => chipBadgeLabel(en, preset, precision)

  assert.equal(badge({ floor: 'any' }), 'Cheapest')
  assert.equal(badge(null), 'Cheapest', 'a failed fetch must not decorate the chip')
  assert.equal(badge({ floor: 'no-four-bit' }), 'Cheapest \u22656-bit')
  assert.equal(badge({ floor: 'eight-bit-up' }), 'Cheapest \u22658-bit')
  assert.equal(badge({ floor: 'full-width' }), 'Cheapest FP16+')

  /* `any` leaves no second half behind: it is absent, not empty, and never a stray separator. */
  assert.equal(badge({ floor: 'any' }).includes('\u00b7'), false)
  assert.equal(badge({ floor: 'any' }).includes(' '), false)
  /* A floor from a newer relay is not allowed to render a raw i18n key. */
  assert.equal(badge({ floor: 'future-floor' }), 'Cheapest')

  assert.equal(precisionShortLabel(en, 'any'), '', 'any is hidden, not labelled')
  assert.equal(precisionShortLabel(en, 'full-width'), 'FP16+')
  assert.equal(precisionFloorOf(undefined), 'any')
  assert.equal(precisionFloorOf('EIGHT-BIT-UP'), 'eight-bit-up')
})

test('the two drilled panes are two distinct lists', () => {
  /* Tier lists the nine presets behind the inherit row; Precision lists four floors with
     the wire levels each admits. Drilling into one or the other swaps the rows, never the
     trigger. */
  const view = {
    presetLabel: (id) => en('preset.' + id),
    profileDefault: 'standard',
    chosenPreset: 'cheapest',
    chosenPrecision: 'eight-bit-up',
    profileDefaultFloor: 'no-four-bit',
    precisionFloors: [...precisionFloors],
  }
  const tier = chipFacetRows(en, 'tier', view)
  const precision = chipFacetRows(en, 'precision', view)

  assert.equal(tier.length, PRESET_ROWS.length + 1, 'inherit, then every preset')
  assert.equal(tier[0].value, '', 'the inherit row is the empty value, as the POST expects')
  assert.equal(tier[0].label, 'Profile default (Standard)')
  assert.deepEqual(tier.slice(1).map((row) => row.value), PRESET_ROWS)
  assert.deepEqual(tier.filter((row) => row.selected).map((row) => row.value), ['cheapest'])
  assert.equal(tier[1].hint, '', 'a preset row stays one line')

  assert.equal(precision.length, precisionFloors.length + 1, 'inherit, then every floor')
  assert.equal(precision[0].value, '', 'the inherit row is the empty value the clear expects')
  assert.equal(precision[0].label, 'Profile default (No four-bit)')
  assert.equal(precision[0].hint, '', 'the inherit row stays one line, like Tier\u2019s')
  assert.deepEqual(precision.slice(1).map((row) => row.value), [...precisionFloors])
  assert.deepEqual(precision.slice(1).map((row) => row.label), [
    'Any',
    'No four-bit',
    'Eight-bit up',
    'Full width',
  ])
  assert.deepEqual(precision.filter((row) => row.selected).map((row) => row.value), [
    'eight-bit-up',
  ])
  /* Every row names what it admits, from the relay's own wire vocabulary. */
  assert.equal(precision[1].hint, 'No filter: every endpoint stays eligible.')
  assert.equal(
    precision[2].hint,
    'Admits ' + precisionWireLevels['no-four-bit'].join(', '),
    'fp6 is 4-bit-adjacent but above it: the no-four-bit floor admits it',
  )
  assert.equal(precision[3].hint, 'Admits ' + precisionWireLevels['eight-bit-up'].join(', '))
  assert.equal(precision[4].hint, 'Admits ' + precisionWireLevels['full-width'].join(', '))

  /* A Session that has chosen nothing ticks the inherit row, not a floor: `Any` there is a
     real choice that survives this Session, not the absence of one. */
  const inherited = chipFacetRows(en, 'precision', Object.assign({}, view, { chosenPrecision: '' }))
  assert.deepEqual(inherited.filter((row) => row.selected).map((row) => row.value), [''])
  assert.equal(inherited[0].label, 'Profile default (No four-bit)')
  /* Each floor is a strictly narrower list than the one before it. */
  assert.ok(precisionWireLevels['full-width'].length < precisionWireLevels['eight-bit-up'].length)
  assert.ok(precisionWireLevels['eight-bit-up'].length < precisionWireLevels['no-four-bit'].length)
  assert.deepEqual(precisionWireLevels.any, [])

  /* The swap is real: the two facets never show the same rows. */
  assert.notDeepEqual(
    tier.map((row) => row.value),
    precision.map((row) => row.value),
  )
  /* The Chinese chip renders Chinese facet and row copy, not English. */
  assert.equal(zh('chip.facet.precision'), '精度')
  assert.equal(chipFacetRows(zh, 'precision', view)[2].label, '不含四位')
})

test('the precision POST names the floor and that floor\u2019s own unknown default', () => {
  /* The frozen body: { session, precision: { floor, includeUnknown } }. `allow` is the
     relay's materialised wire list and is deliberately never sent from here. */
  assert.deepEqual(precisionPostBody('sess-1', 'eight-bit-up'), {
    session: 'sess-1',
    precision: { floor: 'eight-bit-up', includeUnknown: true },
  })
  assert.deepEqual(precisionPostBody('sess-1', 'no-four-bit').precision, {
    floor: 'no-four-bit',
    includeUnknown: true,
  })
  /* "Full width" that admits undeclared precision is not a floor. */
  assert.deepEqual(precisionPostBody('sess-1', 'full-width').precision, {
    floor: 'full-width',
    includeUnknown: false,
  })
  /* `any` is the released behaviour: no list is sent, so the relay's own default (off)
     is named rather than inventing a true the Host would not have produced. */
  assert.deepEqual(precisionPostBody('sess-1', 'any'), {
    session: 'sess-1',
    precision: { floor: 'any', includeUnknown: false },
  })
  /* The per-floor table is the relay's (`lib/quantization.js`): unknown is admitted by
     the two middle floors only. */
  assert.equal(precisionPostBody('s', 'any').precision.includeUnknown, false)
  assert.equal(precisionPostBody('s', 'no-four-bit').precision.includeUnknown, true)
  assert.equal(precisionPostBody('s', 'eight-bit-up').precision.includeUnknown, true)
  assert.equal(precisionPostBody('s', 'full-width').precision.includeUnknown, false)
  assert.equal(precisionPostBody('sess-1', 'nonsense').precision.floor, 'any')
  assert.equal(Object.prototype.hasOwnProperty.call(precisionPostBody('s', 'any').precision, 'allow'), false)

  /* Handing the Session back is not a fifth floor: the wire says `null`, and the Host forgets
     the choice instead of storing `any` as an explicit preference. */
  assert.deepEqual(precisionClearBody('sess-1'), { session: 'sess-1', precision: null })
})

test('a failed precision fetch leaves the chip exactly as it shipped', () => {
  /* The chip must never be the thing that breaks the composer: every junk answer reads as
     "no answer", and the badge then renders the preset alone. */
  for (const junk of [null, undefined, 'x', 42, [], {}, { ok: false }, { precision: null }, { precision: 'x' }]) {
    assert.equal(normalizePrecisionState(junk), null)
  }
  assert.equal(chipBadgeLabel(en, en('preset.cheapest'), null), 'Cheapest')

  const full = normalizePrecisionState({
    precision: {
      floor: 'eight-bit-up',
      includeUnknown: true,
      allow: ['int8', ' fp8 ', ''],
    },
    inherited: true,
    source: 'session',
  })
  assert.deepEqual(full, {
    floor: 'eight-bit-up',
    includeUnknown: true,
    allow: ['int8', 'fp8'],
    inherited: true,
    source: 'session',
    /* The inherit row needs the profile floor and the list before any write: the Host
       answers both on every read, and a relay that named no default falls back to `any`. */
    default: { floor: 'any', includeUnknown: false },
    floors: [...precisionFloors],
  })

  const withDefaults = normalizePrecisionState({
    precision: { floor: 'eight-bit-up', includeUnknown: true },
    inherited: true,
    default: { floor: 'full-width', includeUnknown: false },
    floors: ['full-width', 'eight-bit-up'],
  })
  assert.deepEqual(withDefaults.default, { floor: 'full-width', includeUnknown: false })
  assert.deepEqual(withDefaults.floors, ['full-width', 'eight-bit-up'])
  /* A default the Host did not list still has to be selectable in the inherit row. */
  const strayFloors = normalizePrecisionState({
    precision: { floor: 'any' },
    default: { floor: 'eight-bit-up' },
    floors: ['full-width'],
  })
  assert.deepEqual(strayFloors.floors, ['eight-bit-up', 'full-width'])
  /* A relay that reports the floor without the switch still gets the documented default. */
  assert.equal(normalizePrecisionState({ precision: { floor: 'full-width' } }).includeUnknown, false)
  assert.equal(normalizePrecisionState({ precision: { floor: 'no-four-bit' } }).includeUnknown, true)
  assert.equal(normalizePrecisionState({ precision: { floor: 'any' } }).includeUnknown, false)
  /* `allow: null` is the materialised "sends nothing" of `any`, not a parse failure. */
  assert.equal(normalizePrecisionState({ precision: { floor: 'any', allow: null } }).allow, null)
  assert.equal(normalizePrecisionState({ precision: { floor: 'any' } }).inherited, false)
  assert.equal(normalizePrecisionState({ precision: { floor: 'any' } }).source, 'default')
})

test('both dictionaries carry every key, and the Chinese copy is Chinese', () => {
  /* A key in one language only renders its own name for the other reader. The zh side must
     be real Chinese; the one exemption is a unit (`FP16+`), which is not a translation. */
  const keys = Object.keys(dictionaries.en).sort()
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), keys, 'same key set in both languages')

  const added = keys.filter(
    (key) =>
      key.startsWith('precision.') || key.startsWith('chip.') || key.startsWith('provider.'),
  )
  assert.ok(added.length >= 15, 'the chip keys are registered, not inlined')
  for (const key of added) {
    if (key === 'precision.short.full-width') continue
    assert.match(dictionaries.zh[key], /[\u4e00-\u9fff]/, key + ' is not Chinese')
    assert.notEqual(dictionaries.zh[key], dictionaries.en[key], key + ' is the English string again')
  }
  assert.equal(dictionaries.en['precision.short.full-width'], 'FP16+')
  assert.equal(dictionaries.zh['precision.short.full-width'], 'FP16+')

  /* The provider facet's frozen copy. The cell says `Auto`, the row it opens names what
     that means, and the badge uses the same two halves as the cell. */
  assert.equal(dictionaries.en['chip.facet.provider'], 'Provider')
  assert.equal(dictionaries.zh['chip.facet.provider'], '\u63d0\u4f9b\u5546')
  assert.equal(dictionaries.en['provider.auto'], 'Auto')
  assert.equal(dictionaries.zh['provider.auto'], '\u81ea\u52a8')
  assert.equal(dictionaries.en['provider.autoRow'], 'Auto (OpenRouter routing)')

  /* The frozen short labels, exactly as the collapsed badge shows them. */
  assert.equal(dictionaries.en['precision.short.no-four-bit'], '\u22656-bit')
  assert.equal(dictionaries.en['precision.short.eight-bit-up'], '\u22658-bit')
  assert.equal(dictionaries.en['chip.facet.tier'], 'Tier')
  assert.equal(dictionaries.en['chip.facet.precision'], 'Precision')
  assert.equal(dictionaries.en['precision.unknownAdmitted'], 'Unknown precision is admitted')
})

/** The endpoint row a pinned Session carries, as `/provider` reports it. */
const PIN = {
  tag: 'relace/fp4',
  name: 'Relace',
  tier: 'standard',
  precision: 'fp4',
}

test('the root pane is three cells, and a pin owns the pair it overrides', () => {
  /* The menu opens on the cells, never on a list. Each cell carries the value the trigger
     badges — the preset label, the floor's short label, the endpoint — plus the drill-in
     target. A pinned endpoint decides its own tier and precision, so those two cells state
     the endpoint's values and are disabled; the Provider cell stays open, because it is the
     one that can undo the pin. */
  const view = (overrides) => ({
    presetLabel: (id) => en('preset.' + id),
    activePreset: 'cheapest',
    switchingPreset: false,
    floor: 'any',
    provider: null,
    ...(overrides || {}),
  })

  const cells = chipRootCells(en, view())
  assert.equal(cells.length, 3, 'Tier, Precision then Provider when the Host has no /server-tools')
  assert.deepEqual(cells.map((cell) => cell.facet), ['tier', 'precision', 'provider'])
  assert.deepEqual(cells.map((cell) => cell.label), ['Tier', 'Precision', 'Provider'])
  assert.deepEqual(cells.map((cell) => cell.value), ['Cheapest', 'Any', 'Auto'])
  assert.deepEqual(cells.map((cell) => cell.ariaLabel), [
    'Tier: Cheapest',
    'Precision: Any',
    'Provider: Auto',
  ])
  /* Nothing pinned: nothing is disabled, so the released chip still offers both lists. */
  assert.deepEqual(cells.map((cell) => cell.disabled === true), [false, false, false])
  /* The cells drill into exactly the drilled panes, and root is the pane they sit on. */
  assert.deepEqual(cells.map((cell) => cell.facet), chipPanes.filter((pane) => pane !== chipPaneRoot && pane !== 'tools'))
  assert.equal(chipPaneRoot, 'root')
  assert.equal(chipPanes[0], chipPaneRoot, 'root is the pane the popover opens on')
  /* With a `/server-tools` answer the Tools cell joins the root pane. */
  const withTools = chipRootCells(en, view({
    tools: {
      catalog: [{ id: 'openrouter:web_search', name: 'Web search' }],
      default: [],
      effective: ['openrouter:web_search'],
      inherited: false,
    },
  }))
  assert.equal(withTools.length, 4)
  assert.deepEqual(withTools.map((cell) => cell.facet), ['tier', 'precision', 'provider', 'tools'])
  assert.equal(withTools[3].value, 'Web search')

  /* The floor half reuses the badge's shorthand, not the row's long label. */
  assert.equal(chipRootCells(en, view({ floor: 'eight-bit-up' }))[1].value, '\u22658-bit')
  assert.equal(chipRootCells(en, view({ floor: 'no-four-bit' }))[1].value, '\u22656-bit')
  assert.equal(chipRootCells(en, view({ floor: 'full-width' }))[1].value, 'FP16+')
  assert.equal(chipRootCells(en, view({ floor: 'future-floor' }))[1].value, 'Any')
  /* A Host that never answered reads as `any`, exactly like the badge. */
  assert.equal(chipRootCells(en, view({ floor: null }))[1].value, 'Any')
  /* A preset in flight says so, matching the trigger. */
  assert.equal(
    chipRootCells(en, view({ switchingPreset: true }))[0].value,
    'Switching preset\u2026',
  )

  /* Pinned: the endpoint's own tier and precision stand in, both cells are disabled, and
     the Provider cell is the one control left. */
  const pinned = chipRootCells(en, view({ provider: PIN }))
  assert.deepEqual(pinned.map((cell) => cell.value), ['Standard', 'fp4', 'Relace \u00b7 fp4'])
  assert.deepEqual(pinned.map((cell) => cell.disabled === true), [true, true, false])
  /* A pin whose row declared nothing still states something, rather than an empty cell. */
  const bare = chipRootCells(en, view({ provider: { tag: 'x/y' } }))
  assert.deepEqual(bare.map((cell) => cell.value), ['\u2014', 'unknown', 'x/y \u00b7 unknown'])
  assert.deepEqual(bare.map((cell) => cell.disabled === true), [true, true, false])
  /* A body without a tag is not a pin: the released cells come back. */
  assert.deepEqual(
    chipRootCells(en, view({ provider: { name: 'Relace' } })).map((cell) => cell.value),
    ['Cheapest', 'Any', 'Auto'],
  )

  /* The Chinese cell names itself in Chinese. */
  assert.equal(
    chipRootCells(zh, view({ floor: 'eight-bit-up' }))[1].ariaLabel,
    '\u7cbe\u5ea6\uff08\u5f53\u524d \u22658\u4f4d\uff09',
  )
  assert.equal(chipRootCells(zh, view())[2].label, '\u63d0\u4f9b\u5546')
  assert.equal(chipRootCells(zh, view({ provider: PIN }))[2].value, 'Relace \u00b7 fp4')
})

test('a pinned endpoint badges as the endpoint, and the released badge is untouched', () => {
  /* One trigger, so the badge is the only place the three choices meet. Pinned, the
     endpoint replaces both halves — it outranks the tier and the floor — and keeps a
     separator the released badge does not have. Unpinned, the composition is byte-for-byte
     the string the chip shipped with, which is what keeps an unconfigured chip identical. */
  const preset = 'Cheapest'
  assert.deepEqual(chipBadgeParts(en, preset, { floor: 'eight-bit-up' }), {
    label: 'Cheapest',
    precision: '\u22658-bit',
  })
  assert.deepEqual(chipBadgeParts(en, preset, { floor: 'any' }), {
    label: 'Cheapest',
    precision: '',
  })
  assert.equal(chipBadgeLabel(en, preset, { floor: 'any' }), 'Cheapest', 'no separator crept in')

  assert.deepEqual(chipBadgeParts(en, preset, { floor: 'eight-bit-up' }, PIN), {
    label: 'Relace',
    precision: '\u00b7 fp4',
  })
  assert.equal(chipBadgeLabel(en, preset, { floor: 'eight-bit-up' }, PIN), 'Relace \u00b7 fp4')
  /* A pin stands even when the Host never reported a preset or a floor. */
  assert.equal(chipBadgeLabel(en, preset, null, PIN), 'Relace \u00b7 fp4')
  /* The precision is a shorthand, so it is never translated; `unknown` is a word. */
  assert.equal(chipBadgeLabel(en, preset, null, { tag: 'x/y', precision: 'bf16' }), 'x/y \u00b7 bf16')
  assert.equal(chipBadgeLabel(en, preset, null, { tag: 'x/y' }), 'x/y \u00b7 unknown')
  assert.equal(chipBadgeLabel(zh, preset, null, { tag: 'x/y' }), 'x/y \u00b7 \u672a\u77e5')
  /* Not a tag, not a pin: the ordinary badge is what renders. */
  assert.equal(chipBadgeLabel(en, preset, { floor: 'any' }, { name: 'Relace' }), preset)
  assert.equal(chipBadgeLabel(en, preset, { floor: 'any' }, null), preset)

  /* The Provider cell states exactly what the pinned badge states. */
  assert.equal(pinnedProviderLabel(en, PIN), 'Relace \u00b7 fp4')
  assert.equal(pinnedProviderLabel(en, null), 'Auto')
  assert.equal(pinnedProviderLabel(en, { name: 'Relace' }), 'Auto', 'a body without a tag is no pin')
})

/** A `/providers` body with everything the pane has to place: groups, duplicates, junk. */
const PROVIDER_PAYLOAD = {
  ok: true,
  model: 'deepseek/deepseek-v4',
  fetchedAt: 1_700_000_000_000,
  cached: true,
  providers: [
    {
      tag: 'relace/fp4',
      name: 'Relace',
      tier: 'standard',
      precision: 'fp4',
      inputPrice: 0.035,
      outputPrice: 0.5,
      uptime1d: 100,
      status: 0,
    },
    {
      tag: 'deepinfra/bf16',
      name: 'DeepInfra',
      tier: 'standard',
      precision: 'bf16',
      inputPrice: 0.27,
      outputPrice: 1.1,
      uptime1d: 99.5,
      status: 0,
    },
    {
      tag: 'slowco/fp8',
      name: 'Slowco',
      tier: 'flex',
      precision: 'fp8',
      inputPrice: 0.1,
      outputPrice: 0.2,
      uptime1d: null,
      /* The Host read a zeroed uptime and said so. `status` rides along and is never
         promoted to availability: a negative health code is common on endpoints that
         serve most of a model's traffic. */
      available: false,
      status: 3,
    },
    { tag: 'loose/mxfp4', name: 'Loose', tier: 'priority', precision: 'mxfp4', status: 0 },
    { tag: 'stray/fp16', name: 'Stray', tier: 'standard', precision: 'fp16' },
    { tag: '   ', name: 'No tag' },
  ],
  groups: [
    { id: 'standard', tags: ['relace/fp4', 'deepinfra/bf16', 'not-listed/fp8'] },
    { id: 'flex', tags: ['deepinfra/bf16'] },
    { id: 'unavailable', tags: ['slowco/fp8'] },
    { id: 'free', tags: ['loose/mxfp4'] },
  ],
}

test('the endpoint pane lists the clear row, then every group the host ordered', () => {
  /* One flat list: a heading row per group the Host declared, the endpoints under it, and
     anything the Host did not place appended at the end. Nothing is dropped — a hidden
     endpoint is a pin nobody can clear — and an endpoint outside standard routing is drawn
     quiet rather than withheld. */
  const list = normalizeProviderList(PROVIDER_PAYLOAD)
  const view = (overrides) => ({ providerList: list, pinnedTag: '', ...(overrides || {}) })

  const rows = chipFacetRows(en, 'provider', view({ pinnedTag: 'relace/fp4' }))
  assert.deepEqual(
    rows.map((row) => (row.header === true ? '#' + row.label : row.label)),
    [
      'Auto (OpenRouter routing)',
      '#Standard',
      'Relace',
      'DeepInfra',
      '#Unavailable',
      'Slowco',
      'Loose',
      'Stray',
    ],
    'the clear row first, then the Host order, then whatever no group claimed',
  )
  /* The headings are labels, not options: they carry no value and cannot be picked. */
  assert.deepEqual(
    rows.filter((row) => row.header === true).map((row) => row.value),
    ['', ''],
  )
  assert.equal(rows[0].value, '', 'the clear row posts the empty tag, as the API expects')
  /* Only the pinned tag is ticked, and the clear row is not. */
  assert.deepEqual(rows.filter((row) => row.selected === true).map((row) => row.value), [
    'relace/fp4',
  ])

  /* A row names its trade: precision, price per million and the day's uptime. A field the
     Host did not report is left out rather than printed as a dash. */
  const relace = rows.find((row) => row.value === 'relace/fp4')
  assert.equal(relace.hint, 'fp4 \u00b7 $0.035/$0.5 per M \u00b7 100%')
  assert.equal(rows.find((row) => row.value === 'slowco/fp8').hint, 'fp8 \u00b7 $0.1/$0.2 per M')
  assert.equal(rows.find((row) => row.value === 'loose/mxfp4').hint, 'mxfp4')
  assert.equal(relace.unavailable, false)
  assert.equal(rows.find((row) => row.value === 'slowco/fp8').unavailable, true, 'the Host reported it as not answering')
  assert.equal(rows.find((row) => row.value === 'stray/fp16').unavailable, false)

  /* No pin: the clear row is the ticked one. */
  assert.deepEqual(
    chipFacetRows(en, 'provider', view()).filter((row) => row.selected === true).map((row) => row.value),
    [''],
  )

  /* A Host that 404s the route holds exactly one row — the one that clears a pin — and
     still renders: the menu never depends on a route that may not exist. */
  const empty = chipFacetRows(en, 'provider', { providerList: normalizeProviderList(null) })
  assert.equal(empty.length, 1)
  assert.equal(empty[0].label, 'Auto (OpenRouter routing)')
  assert.equal(empty[0].selected, true)
  /* A view without any list at all is the same pane, not a crash. */
  assert.equal(chipFacetRows(en, 'provider', {}).length, 1)
  /* A pin the Host no longer lists leaves nothing ticked, and the clear row is still there
     to undo it — the chip never invents an endpoint row it cannot verify. */
  const stale = chipFacetRows(en, 'provider', {
    providerList: normalizeProviderList(null),
    pinnedTag: 'relace/fp4',
  })
  assert.deepEqual(stale.filter((row) => row.selected === true), [])
  assert.equal(stale[0].label, 'Auto (OpenRouter routing)')

  /* The headings are translated: the tier words are the preset table's, and the last one
     is the facet's own. */
  const zhRows = chipFacetRows(zh, 'provider', view())
  assert.deepEqual(
    zhRows.filter((row) => row.header === true).map((row) => row.label),
    ['\u6807\u51c6', '\u4e0d\u53ef\u7528'],
  )
  assert.equal(zhRows[0].label, '\u81ea\u52a8\uff08OpenRouter \u8def\u7531\uff09')
})

test('the endpoint pane reads in the order the operator chose', () => {
  /* Sorting is a view decision applied to the rows the Host listed: the headings keep their
     order, the rows inside each one move. A fact the listing does not report sorts last in
     both directions, because a keyless listing reports no speed at all — sorting by throughput
     there has to read exactly as the Host order rather than invent one out of nulls. */
  const list = normalizeProviderList({
    ok: true,
    providers: [
      {
        tag: 'cheap/slow',
        name: 'Cheap Slow',
        inputPrice: 0.01,
        outputPrice: 1,
        cacheReadPrice: 0.001,
        uptime1d: 90,
        latency: { p50: 3000, p90: 4000 },
        throughput: { p50: 20, p90: 10 },
      },
      {
        tag: 'pricey/fast',
        name: 'Pricey Fast',
        inputPrice: 0.5,
        outputPrice: 2,
        cacheReadPrice: 0.2,
        uptime1d: 99.9,
        latency: { p50: 200, p90: 500 },
        throughput: { p50: 300, p90: 100 },
      },
      {
        tag: 'middle/quiet',
        name: 'Middle',
        inputPrice: 0.1,
        outputPrice: 1.5,
        uptime1d: 99,
        latency: { p50: 800 },
        throughput: null,
      },
    ],
    groups: [{ id: 'standard', tags: ['cheap/slow', 'pricey/fast', 'middle/quiet'] }],
  })
  const byTag = new Map(list.providers.map((row) => [row.tag, row]))
  const tags = ['cheap/slow', 'pricey/fast', 'middle/quiet']
  const order = (sort) => sortProviderTags(tags, byTag, sort)

  /* The shipped order is the Host's: cheapest input first, then output. */
  assert.deepEqual(order('default'), tags)
  assert.deepEqual(order('nonsense'), tags, 'an unknown id is the Host order, not a guess')
  /* Throughput reads best-high; the endpoint that reports none goes last. */
  assert.deepEqual(order('throughput'), ['pricey/fast', 'cheap/slow', 'middle/quiet'])
  /* Latency and the prices read best-low. */
  assert.deepEqual(order('latency'), ['pricey/fast', 'middle/quiet', 'cheap/slow'])
  assert.deepEqual(order('uptime'), ['pricey/fast', 'middle/quiet', 'cheap/slow'])
  assert.deepEqual(order('input'), ['cheap/slow', 'middle/quiet', 'pricey/fast'])
  assert.deepEqual(order('output'), ['cheap/slow', 'middle/quiet', 'pricey/fast'])
  /* A row with no cache-read price is missing a fact, so it sorts last rather than first. */
  assert.deepEqual(order('cacheRead'), ['cheap/slow', 'pricey/fast', 'middle/quiet'])
  /* Ties keep the Host's order: the sort is an order, not a lottery. */
  const tied = new Map([
    ['a', { tag: 'a', throughput: { p50: 50, p90: 10 } }],
    ['b', { tag: 'b', throughput: { p50: 50, p90: 10 } }],
  ])
  assert.deepEqual(sortProviderTags(['b', 'a'], tied, 'throughput'), ['b', 'a'])

  /* A keyless listing is every row missing the fact: the order must not move. */
  const keyless = new Map([
    ['a', { tag: 'a', throughput: null }],
    ['b', { tag: 'b', throughput: null }],
  ])
  assert.deepEqual(sortProviderTags(['b', 'a'], keyless, 'throughput'), ['b', 'a'])

  /* The pane applies that order inside each group it drew. */
  const view = (overrides) =>
    ({ providerList: list, pinnedTag: '', providerFacts: { sort: 'throughput' }, ...(overrides || {}) })
  const rows = chipFacetRows(en, 'provider', view())
  assert.deepEqual(
    rows.map((row) => (row.header === true ? '#' + row.label : row.label)),
    ['Auto (OpenRouter routing)', '#Standard', 'Pricey Fast', 'Cheap Slow', 'Middle'],
  )
  assert.equal(normalizeProviderSort('throughput'), 'throughput')
  assert.equal(normalizeProviderSort(''), 'default')
  assert.deepEqual(
    [...providerSorts],
    ['default', 'throughput', 'latency', 'uptime', 'input', 'output', 'cacheRead'],
  )
})

/* An empty answer over rows already held is not "this model has no endpoints": the Host
   caches a failed upstream read as an empty listing and answers it 200 with no error, so the
   two are the same body on the wire. Blanking a working menu for a transient outage is exactly
   the failure the pane's re-read exists to avoid, so the rows stay. */
test('the order is applied inside each group, and a tail-only speed still sorts', () => {
  /* Two groups, so "inside each group" is actually what is asserted: the headings keep the
     Host's order and only the rows move. One row reports p90 and no median — a measured
     endpoint the listing could not put a middle on — and it sorts on that tail. */
  const list = normalizeProviderList({
    ok: true,
    providers: [
      { tag: 'std/fast', name: 'Std Fast', throughput: { p50: 200, p90: 50 }, inputPrice: 0.1 },
      { tag: 'std/tail', name: 'Std Tail', throughput: { p50: null, p90: 90 }, inputPrice: 0.2 },
      { tag: 'std/slow', name: 'Std Slow', throughput: { p50: 20, p90: 10 }, inputPrice: 0.3 },
      { tag: 'flex/faster', name: 'Flex Faster', throughput: { p50: 300, p90: 80 }, inputPrice: 0.4 },
      { tag: 'flex/slowest', name: 'Flex Slowest', throughput: { p50: 10, p90: 5 }, inputPrice: 0.5 },
    ],
    groups: [
      { id: 'standard', tags: ['std/fast', 'std/tail', 'std/slow'] },
      { id: 'flex', tags: ['flex/faster', 'flex/slowest'] },
    ],
  })
  const rows = chipFacetRows(en, 'provider', {
    providerList: list,
    pinnedTag: '',
    providerFacts: { sort: 'throughput' },
  })
  assert.deepEqual(
    rows.map((row) => (row.header === true ? '#' + row.label : row.label)),
    [
      'Auto (OpenRouter routing)',
      '#Standard',
      'Std Fast',
      'Std Tail',
      'Std Slow',
      '#Flex',
      'Flex Faster',
      'Flex Slowest',
    ],
    'each group is ordered on its own, and 300 tok/s under Flex does not jump the Standard heading',
  )
})

test('an empty listing keeps the rows on screen, and is never cached over them', () => {
  const held = { providers: [{ tag: 'a/fp4' }, { tag: 'b/fp8' }], groups: [] }
  const empty = { providers: [], groups: [] }
  const next = { providers: [{ tag: 'c/fp4' }], groups: [] }
  const nothing = { providers: [], groups: [] }

  assert.equal(nextProviderList(held, empty), null, 'nothing on the wire may erase rows that are still true')
  assert.equal(nextProviderList(held, null), null, 'no answer is no answer')
  assert.deepEqual(nextProviderList(nothing, empty), empty, 'with nothing on screen the empty answer is taken')
  assert.deepEqual(nextProviderList(nothing, next), next)
  assert.deepEqual(nextProviderList(held, next), next, 'a real answer always replaces')
})

test('the endpoint pane filters by name or tag, and says so when nothing matches', () => {
  const list = normalizeProviderList({
    ok: true,
    providers: [
      { tag: 'relace/fp4', name: 'Relace', inputPrice: 0.035, outputPrice: 0.5 },
      { tag: 'wafer/us', name: 'Wafer', inputPrice: 0.038, outputPrice: 0.5 },
      { tag: 'deepinfra/fp8', name: 'DeepInfra', inputPrice: 0.1, outputPrice: 0.6 },
    ],
    groups: [
      { id: 'standard', tags: ['relace/fp4', 'wafer/us'] },
      { id: 'flex', tags: ['deepinfra/fp8'] },
    ],
  })
  const view = (query, overrides) =>
    ({ providerList: list, pinnedTag: '', query, ...(overrides || {}) })

  /* A display name matches, case-insensitively, and so does the tag — which is where a region
     or a quantization is spelled, and what a pin actually writes. */
  assert.equal(providerMatchesQuery({ name: 'Relace', tag: 'relace/fp4' }, 'RELA'), true)
  assert.equal(providerMatchesQuery({ name: 'Relace', tag: 'relace/fp4' }, 'fp4'), true)
  assert.equal(providerMatchesQuery({ name: 'Relace', tag: 'relace/fp4' }, 'wafer'), false)
  assert.equal(providerMatchesQuery({ name: 'Relace', tag: 'relace/fp4' }, '   '), true)
  assert.equal(providerMatchesQuery(null, ''), true)
  assert.equal(providerMatchesQuery(null, 'x'), false)

  /* The clear row survives every search — it is how a pin is undone, and hiding it would make
     an accidental pin unremovable while the box is full. */
  const relace = chipFacetRows(en, 'provider', view('relace'))
  assert.deepEqual(
    relace.map((row) => (row.header === true ? '#' + row.label : row.label)),
    ['Auto (OpenRouter routing)', '#Standard', 'Relace'],
    'a group with nothing left takes its heading with it',
  )
  assert.equal(relace[0].value, '', 'the clear row posts the empty tag')
  assert.equal(relace[0].selected, true)

  /* Matching by tag works the same way, and takes the row out of its own heading. */
  const byTag = chipFacetRows(en, 'provider', view('fp8'))
  assert.deepEqual(byTag.map((row) => (row.header === true ? '#' + row.label : row.label)), [
    'Auto (OpenRouter routing)',
    '#Flex',
    'DeepInfra',
  ])

  /* Nothing matches: the pane is the clear row alone, and the note under it says why. */
  const none = chipFacetRows(en, 'provider', view('zzz'))
  assert.deepEqual(none.map((row) => row.label), ['Auto (OpenRouter routing)'])
  assert.equal(providerPaneHint(en, list, '', 'zzz'), 'No endpoint matches \u201czzz\u201d.')
  assert.equal(providerPaneHint(zh, list, '', 'zzz'), '没有匹配\u201czzz\u201d的端点。')
  /* Without a query the hint is the one that was already there. */
  assert.match(providerPaneHint(en, list, '', ''), /pinned endpoint bypasses/)
})

test('the endpoint readers absorb an older host instead of throwing', () => {
  /* Every refusal — a 404 from a Host that predates the route, the route's own 502, a body
     that is not this API — has to read as "nothing listed", because the Provider cell then
     says `Auto` and the pane keeps its clear row. */
  const empty = {
    model: '',
    fetchedAt: null,
    cached: false,
    providers: [],
    groups: [],
  }
  for (const junk of [
    null,
    undefined,
    'x',
    42,
    [],
    {},
    { ok: false },
    { error: 'not found' },
    { providers: 'nope', groups: 'nope' },
    { providers: [null, 'x', { tag: '   ' }] },
  ]) {
    assert.deepEqual(normalizeProviderList(junk), empty, 'a non-answer is an empty list')
  }

  const list = normalizeProviderList(PROVIDER_PAYLOAD)
  assert.equal(list.model, 'deepseek/deepseek-v4')
  assert.equal(list.providers.length, 5, 'a row that cannot name a tag is not a row')
  assert.deepEqual(list.providers.map((row) => row.tag), [
    'relace/fp4',
    'deepinfra/bf16',
    'slowco/fp8',
    'loose/mxfp4',
    'stray/fp16',
  ])
  /* Group order is the Host's; a tag listed twice stays under its first group, a tag the
     list does not carry is dropped, and a tag no group claimed gets a group of its own so
     it renders instead of vanishing. */
  assert.deepEqual(list.groups, [
    { id: 'standard', tags: ['relace/fp4', 'deepinfra/bf16'] },
    { id: 'unavailable', tags: ['slowco/fp8'] },
    { id: 'free', tags: ['loose/mxfp4'] },
    { id: '', tags: ['stray/fp16'] },
  ])
  assert.equal(list.fetchedAt, 1_700_000_000_000)
  assert.equal(list.cached, true)

  /* Availability is the Host's answer, derived from uptime. `status` is never promoted to
     it — the real DeepSeek V4.1 Flash listing reports -5 on the endpoint carrying a third
     of that model's tokens — and an absent `available` is treated as alive rather than dead. */
  assert.equal(list.providers[0].available, true)
  assert.equal(list.providers[2].available, false)
  assert.equal(normalizeProviderList({ providers: [{ tag: 'a/b', available: false }] }).providers[0].available, false)
  assert.equal(normalizeProviderList({ providers: [{ tag: 'a/b', status: -5 }] }).providers[0].available, true, 'a health code is not a verdict')
  assert.equal(normalizeProviderList({ providers: [{ tag: 'a/b', status: 0 }] }).providers[0].available, true)
  /* An unrecognised precision is its own value, not the loss of one. */
  assert.equal(normalizeProviderList({ providers: [{ tag: 'a/b', precision: 'fp17' }] }).providers[0].precision, 'unknown')
  assert.equal(normalizeProviderList({ providers: [{ tag: 'a/b', name: '  ' }] }).providers[0].name, 'a/b')

  /* `/provider`: a Session pin, a clear, and a body that is not this API. */
  for (const junk of [null, undefined, 'x', 42, [], {}, { ok: false }]) {
    assert.equal(normalizeProviderState(junk), null)
  }
  assert.equal(
    normalizeProviderState(PROVIDER_PAYLOAD),
    null,
    'a `/providers` body is not a pin answer',
  )
  assert.deepEqual(
    normalizeProviderState({
      ok: true,
      session: 'sess-1',
      provider: { tag: 'relace/fp4', name: 'Relace', tier: 'standard', precision: 'fp4' },
      chosen: 'relace/fp4',
      model: 'deepseek/deepseek-v4',
      available: true,
    }),
    {
      provider: { tag: 'relace/fp4', name: 'Relace', tier: 'standard', precision: 'fp4' },
      chosen: 'relace/fp4',
      model: 'deepseek/deepseek-v4',
      available: true,
    },
  )
  assert.deepEqual(normalizeProviderState({ ok: true, provider: null, chosen: null, model: null }), {
    provider: null,
    chosen: null,
    model: null,
    available: true,
  })
  assert.equal(normalizeProviderState({ ok: true, provider: null }).available, true)
  assert.equal(
    normalizeProviderState({ ok: true, provider: null, available: false }).available,
    false,
  )
  assert.equal(normalizeProviderPin({ name: 'Relace' }), null, 'a pin is its tag')
  assert.equal(normalizeProviderPin('relace/fp4'), null)
})

test('the endpoint list is asked for per model, not per preset variant', () => {
  /* `:floor` and `:nitro` are levers the relay applies itself: every variant of one model
     lands on the same endpoints, so a variant inside the id would mint one fetch and one
     cache row per preset the Session ever tried. Any other suffix is part of the id. */
  assert.equal(baseModelId('deepseek/deepseek-v4:floor'), 'deepseek/deepseek-v4')
  assert.equal(baseModelId('deepseek/deepseek-v4:nitro'), 'deepseek/deepseek-v4')
  assert.equal(baseModelId(' deepseek/deepseek-v4:floor '), 'deepseek/deepseek-v4')
  assert.equal(baseModelId('deepseek/deepseek-v4'), 'deepseek/deepseek-v4')
  assert.equal(baseModelId('openai/gpt-5:online'), 'openai/gpt-5:online', 'only price variants are stripped')
  assert.equal(baseModelId(':floor'), ':floor', 'a bare suffix is not a variant of a model')
  assert.equal(baseModelId(null), '')
  assert.equal(baseModelId(undefined), '')

  /* The vocabularies the cells and the rows are read against. */
  assert.deepEqual([...providerTiers], ['standard', 'flex', 'priority'])
  assert.deepEqual([...providerPrecisions], ['fp4', 'fp8', 'mxfp4', 'bf16', 'unknown'])
  /* A row's hint never invents a fact: what is missing is missing. */
  assert.equal(providerHint(en, { precision: 'unknown' }), 'unknown')
  assert.equal(providerHint(en, null), '')

  /* A pin belongs to the model it was pinned for: the Host reports the id, so a pin left
     over from another model is not this model's endpoint. A missing id is trusted. */
  const pinned = { ok: true, provider: PIN, chosen: PIN.tag, model: 'deepseek/deepseek-v4' }
  assert.deepEqual(providerPinForModel(pinned, 'deepseek/deepseek-v4'), PIN)
  assert.deepEqual(
    providerPinForModel(pinned, 'deepseek/deepseek-v4:floor'),
    PIN,
    'a variant is the same model: the id is compared without its suffix',
  )
  assert.deepEqual(
    providerPinForModel({ ...pinned, model: 'deepseek/deepseek-v4:floor' }, 'deepseek/deepseek-v4'),
    PIN,
  )
  assert.equal(
    providerPinForModel(pinned, 'deepseek/deepseek-v5'),
    null,
    "another model's pin is not this chip's endpoint",
  )
  assert.deepEqual(providerPinForModel({ ...pinned, model: null }, 'deepseek/deepseek-v4'), PIN)
  assert.equal(providerPinForModel({ ok: true, provider: null }, 'deepseek/deepseek-v4'), null)
  assert.equal(providerPinForModel(null, 'deepseek/deepseek-v4'), null)
  assert.equal(providerPinForModel({ provider: { name: 'Relace' } }, 'deepseek/deepseek-v4'), null)
})

test('Escape and Shift+Tab leave a drilled pane before they close the popover', () => {
  /* The model picker's ladder: the first press backs out of a list to the cell that opened
     it, the second closes. Anything else leaves the pane alone. */
  assert.equal(chipPaneAfterKey('tier', 'Escape', false), chipPaneRoot)
  assert.equal(chipPaneAfterKey('precision', 'Escape', false), chipPaneRoot)
  assert.equal(chipPaneAfterKey('tier', 'Tab', true), chipPaneRoot, 'Shift+Tab backs out too')
  assert.equal(chipPaneAfterKey('precision', 'Tab', true), chipPaneRoot)
  assert.equal(chipPaneAfterKey('provider', 'Escape', false), chipPaneRoot)
  assert.equal(chipPaneAfterKey('provider', 'Tab', true), chipPaneRoot)
  assert.equal(chipPaneAfterKey(chipPaneRoot, 'Escape', false), null, 'the second press closes')
  assert.equal(chipPaneAfterKey(chipPaneRoot, 'Tab', true), null, 'Shift+Tab closes from root')
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Tab', 'a']) {
    assert.equal(chipPaneAfterKey('precision', key, false), 'precision', key + ' stays drilled')
    assert.equal(chipPaneAfterKey('provider', key, false), 'provider', key + ' stays drilled')
  }
  assert.equal(chipPaneAfterKey(chipPaneRoot, 'Tab', false), chipPaneRoot, 'Tab alone moves on')
})

test('the chip is one trigger over a two-level root-cell menu that drills in', async () => {
  /* Structural pins for what a unit test cannot render: one composer control, a root pane
     of menuitem cells over a real listbox, both control routes addressed, and a pick that
     returns to the root cells without closing. The tab idiom is gone from the chip for good
     (the usage dialog's own tabs are a different surface and stay). */
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const chip = source.slice(
    source.indexOf('function ChipOption'),
    source.indexOf('/* ----------------------------------------- sidebar spend card'),
  )
  assert.ok(chip.includes('function TierChip'), 'the slice covers the chip and both row types')

  assert.equal((source.match(/style: chipStyle\(/g) || []).length, 1, 'one chip, not a second control')
  assert.match(chip, /'aria-haspopup': 'menu'/, 'the trigger opens a menu')
  assert.match(chip, /'aria-expanded': open/)

  /* The idle trigger prints both choices: the preset in the primary tone and the floor in the
     caption tone, the way the model seat prints "model  effort". The floor span is conditional,
     so `any` renders the first half alone and an unconfigured chip cannot grow a stray gap. */
  assert.match(chip, /style: CHIP_TEXT_STYLE \}, badgeParts\.label/)
  assert.match(chip, /style: CHIP_PRECISION_STYLE \}, badgeParts\.precision/)
  assert.match(chip, /badgeParts\.precision === ''/)
  assert.match(source, /caption: 'var\(--dsw-alias-label-caption/)

  /* Root pane: a menu whose cells are buttons with label, current value and a chevron. */
  assert.match(chip, /role: 'menu'/)
  assert.match(chip, /role: 'menuitem'/)
  assert.match(chip, /CHIP_CELL_LABEL_STYLE/)
  assert.match(chip, /CHIP_CELL_VALUE_STYLE/)
  assert.match(chip, /CHIP_CELL_CHEVRON_STYLE/)
  assert.match(source, /function chipCellStyle/, 'the cell keeps the 34px full-width anatomy')

  /* Drilled pane: still a real listbox of options. */
  assert.match(chip, /role: 'listbox'/)
  assert.match(chip, /role: 'option'/)
  assert.equal(/role: 'tablist'/.test(chip), false, 'no tablist role')
  assert.equal(/role: 'tab'/.test(chip), false, 'no tab role')
  assert.equal(/role: 'tabpanel'/.test(chip), false, 'no tabpanel role')
  assert.equal(/aria-controls/.test(chip), false, 'no tab wiring left behind')

  /* Opening always lands on the root pane, and each cell drills into its own list. */
  assert.match(chip, /useState\(CHIP_PANE_ROOT\)/)
  assert.match(chip, /const drill = \(next\) => \{/)
  /* Opening the endpoint pane re-reads its listing: the mount read lands before the relay has
     spent a key on the model, and nothing else would ever replace that keyless answer. */
  assert.match(chip, /const refreshProviderPane = \(\) => \{/)
  assert.match(chip, /if \(next === 'provider'\) refreshProviderPane\(\)/)
  assert.match(chip, /drill\(cell\.facet\)/)
  assert.match(chip, /cells\.map\(\(cell\) =>/)
  assert.match(chip, /chipPaneAfterKey\(pane, event\.key/)
  assert.match(chip, /pendingFocusRef\.current = from/, 'back hands focus to the opening cell')
  assert.match(
    chip,
    /\[role="option"\]\[aria-selected="true"\]:not\(\[disabled\]\)/,
    'a drill focuses the ticked row',
  )

  /* The endpoint pane searches its own list, and Escape undoes a search before it leaves:
     the pane keeps the heading rows, so a filtered list has to stay grouped. */
  assert.match(chip, /'data-provider-search': 'true'/)
  assert.match(chip, /setProviderQuery\(event\.target\.value\)/)
  assert.match(chip, /providerQuery !== ''/)
  assert.match(chip, /providerPaneHint\(t, providerList, pinnedTag, providerQuery\)/)

  /* Both cells address the control API on this page origin, and neither writes config. */
  assert.match(chip, /CONTROL_PREFIX \+ '\/precision\?session='/)
  assert.match(chip, /postControl\('\/precision'/)
  assert.match(chip, /postControl\('\/tier'/)

  /* The endpoint facet addresses both of its routes, asks for the base model id, and joins
     the same one-mutation guard: a pin and a floor can never be written at once. The listing
     read lives beside the client cache as `readProviderList`, so the URL is pinned on the
     module and the chip is pinned to the call that uses it. */
  assert.match(source, /CONTROL_PREFIX \+ '\/providers\?model='/)
  assert.match(chip, /readProviderList\(origin, base, controller\.signal\)/)
  assert.match(chip, /CONTROL_PREFIX \+ '\/provider\?session='/)
  assert.match(chip, /postControl\('\/provider'/)
  assert.match(chip, /baseModelId\(modelKey\)/)
  assert.match(
    chip,
    /const busy = pendingTier !== null \|\| pendingPrecision !== null \|\| pendingProvider !== null \|\| pendingTools !== undefined;/,
  )
  /* A cell a pin owns launches no list, and the render says so in the same place the
     keyboard's `:not([disabled])` walk does. */
  assert.match(chip, /cell !== undefined && cell\.disabled === true/)
  assert.match(chip, /disabled: cell\.disabled/)
  assert.match(chip, /value: cell\.value/, 'every cell is rendered from the same list')
  /* The endpoint pane's headings are labels the arrow keys must not land on. */
  assert.match(chip, /role: 'presentation'/)

  /* The switch handlers never close the popover; a pick returns to the root cells and
     leaves it open, which is the one deliberate difference from the model picker. */
  const sw = chip.slice(
    chip.indexOf('const switchTier = async'),
    chip.indexOf('/* The focusable items of the pane'),
  )
  assert.ok(sw.includes('const switchPrecision'), 'both switch handlers are in the slice')
  assert.equal(sw.includes('setOpen(false)'), false, 'a pick never closes')

  const pick = chip.slice(
    chip.indexOf('const chooseRow'),
    chip.indexOf('const menuStyle = Object.assign'),
  )
  assert.ok(pick.length > 0)
  assert.match(pick, /setPane\(CHIP_PANE_ROOT\)/, 'a pick comes back to the root cells')
})

test('a row states how fast the endpoint answers, in whole units', () => {
  /* Both speed facts are OpenRouter's rolling 30-minute percentiles: time to the first
     token, and output tokens per second. Rounding is the difference between a fact and a
     measurement report — a millisecond count is not a price. */
  const row = {
    tag: 'relace/fp4',
    name: 'Relace',
    precision: 'fp4',
    inputPrice: 0.035,
    outputPrice: 0.5,
    uptime1d: 99.65,
    latency: { p50: 929.5, p90: 3768.5 },
    throughput: { p50: 100.99999, p90: 35.2 },
  }
  assert.equal(providerHint(en, row), 'fp4 \u00b7 $0.035/$0.5 per M \u00b7 99.65% \u00b7 101 tok/s \u00b7 930 ms')

  /* The pair is labelled rather than printed as a range: throughput's p90 is the *slower*
     tenth, so a bare `101/35 tok/s` would read backwards. */
  assert.equal(
    providerHint(en, row, { percentiles: 'p50p90' }),
    'fp4 \u00b7 $0.035/$0.5 per M \u00b7 99.65% \u00b7 p50 101 \u00b7 p90 35 tok/s \u00b7 p50 930 \u00b7 p90 3769 ms',
  )

  /* A fact the operator turned off is not stated at all — the line reflows, it does not
     leave a gap where the fact used to be. */
  assert.equal(providerHint(en, row, { throughput: false }), 'fp4 \u00b7 $0.035/$0.5 per M \u00b7 99.65% \u00b7 930 ms')
  assert.equal(
    providerHint(en, row, { price: false, uptime: false, latency: false }),
    'fp4 \u00b7 101 tok/s',
  )
  assert.equal(
    providerHint(en, row, {
      precision: false,
      price: false,
      uptime: false,
      throughput: false,
      latency: false,
    }),
    '',
    'every fact off leaves the row its name, not a floating separator',
  )

  /* A listing read without a key reports neither number, and the row is what it always was. */
  assert.equal(
    providerHint(en, { precision: 'fp4', inputPrice: 0.035, outputPrice: 0.5, uptime1d: 100 }),
    'fp4 \u00b7 $0.035/$0.5 per M \u00b7 100%',
  )

  /* In the pair form one missing percentile still states the one that exists — labelled,
     because an unlabelled number would claim to be the median — and never a dash. */
  assert.equal(
    providerHint(en, { precision: 'fp4', latency: { p50: 930, p90: null } }, { percentiles: 'p50p90' }),
    'fp4 \u00b7 p50 930 ms',
  )
  assert.equal(
    providerHint(en, { precision: 'fp4', latency: { p50: null, p90: 3769 } }, { percentiles: 'p50p90' }),
    'fp4 \u00b7 p90 3769 ms',
  )
  /* ...and the translation speaks the same parts. */
  assert.equal(
    providerHint(zh, { precision: 'fp4', throughput: { p50: 50, p90: null } }, { percentiles: 'p50p90' }),
    'fp4 \u00b7 p50 50 token/\u79d2',
  )
})

test('the display preference is tolerant, and a Host without the route is not offered one', () => {
  /* Absent means on: a hand-edited row that names two facts must not hide the other three. */
  assert.deepEqual(providerFacts({ throughput: false }), {
    precision: true,
    price: true,
    uptime: true,
    throughput: false,
    latency: true,
    percentiles: 'p50',
    sort: 'default',
  })
  /* Only an explicit `false` hides; junk reads as the default, the way the config readers
     treat every other preference. */
  assert.equal(providerFacts({ latency: 'no' }).latency, true)
  assert.equal(providerFacts({ percentiles: 'p90' }).percentiles, 'p50')
  assert.equal(providerFacts({ percentiles: 'p50p90' }).percentiles, 'p50p90')
  assert.deepEqual(providerFacts(null), { ...providerDefaults })
  assert.deepEqual(providerFacts('on'), { ...providerDefaults })

  /* The payload reader is the availability gate: no `providerFacts` key, no control. */
  assert.equal(providerFactsPayload({ ok: false }), null)
  assert.equal(providerFactsPayload({ ok: true }), null)
  assert.equal(providerFactsPayload(null), null)
  assert.equal(providerFactsPayload({ ok: true, providerFacts: { uptime: false } }).uptime, false)
  /* The sort travels with the flags: the chip reads one object, so an answer that carries it
     produces it, and a Host from before the field still answers something usable. */
  assert.equal(providerFactsPayload({ ok: true, providerFacts: { sort: 'latency' } }).sort, 'latency')
  assert.equal(providerFactsPayload({ ok: true, providerFacts: {} }).sort, 'default')
})

test('the Host and the client agree on the sort vocabulary, id for id', async () => {
  /* The two lists are deliberately separate — the client must not import the Host — so a drift
     between them would ship as a menu that offers an order the Host cannot store, or hides one
     it can. The Host's list is the contract; the client's is what the page draws. */
  const host = await import('../index.js')
  assert.deepEqual([...providerSorts], [...host.PROVIDER_SORTS])
  assert.ok(providerSorts.includes(providerDefaults.sort), 'the default order is one of the ids')
})

test('the display settings offer the sort only when the Host reports one', async () => {
  /* The control is built from the ids the normaliser accepts, and gated on the answer carrying
     the field: the relay stores the whole normalised object, so a Host from before the setting
     omits the key — and a control whose write would be dropped is not offered. */
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /PROVIDER_SORTS\.map\(\(key\) => \(\{/)
  assert.match(source, /sortSupported\s*\? h\(/)
  assert.match(source, /setSortSupported\(/)
  assert.match(source, /stage\(\{ sort: normalizeProviderSort\(value\) \}\)/)
})

test('the row reader carries both speed facts, and null when the Host reported none', () => {
  const list = normalizeProviderList({
    ok: true,
    providers: [
      { tag: 'a/b', latency: { p50: 100, p90: 400 }, throughput: { p50: 50, p90: 20 } },
      { tag: 'c/d', latency: null, throughput: null },
      { tag: 'e/f', latency: { junk: true }, throughput: 'fast' },
      { tag: 'g/h', latency: { p50: 100 } },
    ],
  })
  const [fast, silent, junk, half] = list.providers
  assert.deepEqual(fast.latency, { p50: 100, p90: 400 })
  assert.deepEqual(fast.throughput, { p50: 50, p90: 20 })
  assert.equal(silent.latency, null)
  assert.equal(silent.throughput, null)
  assert.equal(junk.latency, null, 'an object with no usable percentile is no statement')
  assert.equal(junk.throughput, null)
  assert.deepEqual(half.latency, { p50: 100, p90: null }, 'one percentile is still a fact')
})

/* The pane re-reads its listing every time it opens, so the read has to distinguish "the Host
   did not answer" from "the model has no endpoints": the first keeps the rows already on screen
   (a Host upgraded mid-page must not be blanked by its own refusal), the second replaces them.
   Reading a refusal as an empty list is the version of this that looks like the menu is broken. */
test('a listing the Host did not answer reads as null, not as a model with no endpoints', async () => {
  const original = globalThis.fetch
  const calls = []
  const reply = (body) => async (url, init) => {
    calls.push({ url, init })
    return { ok: true, status: 200, json: async () => body }
  }
  try {
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init })
      return { ok: false, status: 404, json: async () => ({ ok: false }) }
    }
    assert.equal(await readProviderList('http://127.0.0.1:8791', 'vendor/model'), null)

    globalThis.fetch = reply({ ok: false, error: { message: 'upstream down' } })
    assert.equal(await readProviderList('http://127.0.0.1:8791', 'vendor/model'), null)

    globalThis.fetch = async () => {
      throw new Error('connection cut')
    }
    assert.equal(await readProviderList('http://127.0.0.1:8791', 'vendor/model'), null)

    globalThis.fetch = reply({
      ok: true,
      model: 'vendor/model',
      providers: [
        { tag: 'a/fp4', latency: { p50: 930, p90: 3769 }, throughput: { p50: 101, p90: 35 } },
      ],
      groups: [{ id: 'standard', tags: ['a/fp4'] }],
    })
    const list = await readProviderList('http://127.0.0.1:8791', 'vendor/model')
    assert.equal(list.model, 'vendor/model')
    assert.deepEqual(list.providers[0].throughput, { p50: 101, p90: 35 })
    assert.deepEqual(list.providers[0].latency, { p50: 930, p90: 3769 })
    assert.deepEqual(list.groups, [{ id: 'standard', tags: ['a/fp4'] }])
  } finally {
    globalThis.fetch = original
  }
  assert.match(
    calls[0].url,
    /\/__openrouter-plus\/providers\?model=vendor%2Fmodel$/,
    'the model is the one query the Host reads, encoded',
  )
  assert.equal(calls[0].init.cache, 'no-store')
})

/* The page is usually opened over a Session that is still streaming, and a tab under that
   load can lose its first /status read to the twelve-second timeout: the request is aborted,
   snapshot stays null, and the operator is shown a header and nothing else. The last answer is
   therefore kept for the next mount, and painted while the first poll is in flight. The rest of
   the block pins hardening around that paint — the poll restarts only on refreshKey, and its
   next tick is scheduled in a finally — not a diagnosed cause of the timeout. */
test('the settings page paints its last answer and survives a re-render', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /useState\(readCachedStatus\)/, 'the page seeds from the cached answer')
  assert.match(source, /writeCachedStatus\(answer\.body\)/, 'and refreshes it on every poll')
  assert.match(source, /factsSeedRef/, 'the display section is seeded too')
  assert.match(source, /readCachedFacts\(\)/)
  /* The poll is mount-scoped and restarts for one reason: a refresh (a retry, or the re-read
     after a write). The translate function travels through a ref so it cannot become a second
     reason — hardening for a seat that ever hands the page a per-render function. */
  assert.match(source, /\}, \[refreshKey\]\);/, 'the poll restarts on refreshKey alone')
  assert.doesNotMatch(source, /\}, \[refreshKey, t\]\);/)
  assert.match(source, /\} finally \{/, 'a failing poll still schedules the next one')
  assert.match(source, /schedule\(POLL_INTERVAL_MS\);\s*\}\s*\};/)
  /* A 404 is the one refusal that withdraws the section: the route is gone. */
  assert.match(source, /response\.status === 404/)
  assert.match(source, /clearCachedFacts\(\)/)
})

test('the last answer survives the tab, and a store it cannot use is no answer', () => {
  const store = new Map()
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  }
  const define = (value) =>
    Object.defineProperty(globalThis, 'sessionStorage', { value, configurable: true })
  define(storage)
  try {
    assert.equal(readCachedStatus(), null, 'nothing is painted before the first answer')
    /* The wire body, not the normalised one: re-reading it through the same normaliser is
       what keeps a body written by another build out of this page. */
    const body = {
      ok: true,
      version: '0.7.0',
      metrics: { requests: 7, promptTokens: 70, completionTokens: 7 },
    }
    assert.equal(writeCachedStatus(body), true)
    const painted = readCachedStatus()
    assert.equal(painted.version, '0.7.0')
    assert.equal(painted.metrics.requests, 7)
    assert.equal(painted.metrics.promptTokens, 70)

    /* A refused body is no answer rather than a broken page. */
    store.set(storageKeys.status, JSON.stringify({ body: { ok: false } }))
    assert.equal(readCachedStatus(), null)
    store.set(storageKeys.status, 'not json')
    assert.equal(readCachedStatus(), null)
    store.set(storageKeys.status, JSON.stringify({ body: null }))
    assert.equal(readCachedStatus(), null)

    /* The facts travel with the flag that says whether the Host carries the sort at all: a
       Host from before the field answers neither, and the page must not offer the control. */
    assert.equal(writeCachedFacts({ ...providerDefaults, sort: 'throughput' }, true), true)
    const facts = readCachedFacts()
    assert.equal(facts.facts.sort, 'throughput')
    assert.equal(facts.sort, true)
    writeCachedBody(storageKeys.facts, { facts: { uptime: false }, sort: false })
    const older = readCachedFacts()
    assert.equal(older.facts.uptime, false)
    assert.equal(older.sort, false)

    /* A 404 from the Host means the route is gone, so the answer behind it is dropped too:
       the next mount must not seed a control whose write would 404. */
    assert.equal(clearCachedFacts(), true)
    assert.equal(readCachedFacts(), null)

    /* A store that refuses to write costs the next mount a paint, never the page. */
    define({
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('full')
      },
    })
    assert.equal(readCachedStatus(), null)
    assert.equal(writeCachedStatus(body), false)
  } finally {
    Reflect.deleteProperty(globalThis, 'sessionStorage')
  }
  /* No storage at all - a sandboxed page - is the same "wait for the poll". */
  assert.equal(readCachedStatus(), null)
  assert.equal(readCachedFacts(), null)
  assert.equal(writeCachedStatus({ ok: true }), false)
})

/* The user-tracking switch decides what a third party receives about the person making the
   requests, so it is drawn from the same `/status` snapshot the page already polls. Rendering
   `PageBody` against a cached answer is what proves the row actually draws — a source-text
   grep cannot catch a control wired to an undefined identifier — and the older-Host case is
   the gate: no field, no switch, rather than a write that would 404. */
test('the settings page draws the user-tracking switch, and withdraws it on an older Host', () => {
  const store = new Map()
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  }
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true })
  /** Open the page on one panel; the page remembers the tab in the same store. */
  const openTab = (id) => sessionStorage.setItem(storageKeys.tab, id)
  const status = (extra) => ({
    ok: true,
    version: '0.9.0',
    routes: { '/v1': null },
    metrics: { requests: 0, promptTokens: 0, completionTokens: 0 },
    ...extra,
  })
  /** The switch's own input, found through the label that names it. */
  const switchInput = (page) => {
    const label = findElementWhere(
      page,
      (node) => node.type === 'label' && elementText(node).join(' ').includes(en('userTracking.toggle')),
    )
    return label === null ? null : findElement(label, 'input')
  }
  try {
    // On: the switch is ticked and the hint names the identifier every request carries.
    assert.equal(writeCachedStatus(status({ userTracking: { enabled: true, id: 'dsh-abc123' } })), true)
    openTab('privacy')
    const onPage = PageBody({ t: en, seat: 'settings' })
    const onText = elementText(onPage).join(' ')
    assert.ok(onText.includes(en('userTracking.caption')), 'the section is drawn')
    assert.ok(onText.includes(en('userTracking.toggle')), 'the switch has its label')
    assert.ok(
      onText.includes(en('userTracking.on', { id: 'dsh-abc123' })),
      'the identifier that will be sent is printed, not hidden',
    )
    assert.equal(switchInput(onPage).props.checked, true)
    assert.equal(switchInput(onPage).props.type, 'checkbox')

    // Off: the same row, unticked, explains the account-level identity instead.
    writeCachedStatus(status({ userTracking: { enabled: false, id: '' } }))
    openTab('privacy')
    const offPage = PageBody({ t: en, seat: 'settings' })
    assert.ok(elementText(offPage).join(' ').includes(en('userTracking.off')))
    assert.equal(switchInput(offPage).props.checked, false)

    // A Host from before the field: the tab explains the setting, but offers no switch
    // that would 404.
    writeCachedStatus(status({}))
    openTab('privacy')
    const olderPage = PageBody({ t: en, seat: 'settings' })
    const olderText = elementText(olderPage).join(' ')
    assert.ok(olderText.includes(en('userTracking.caption')), 'the tab still names the setting')
    assert.ok(olderText.includes(en('userTracking.unavailable')), 'and says why there is no switch')
    assert.equal(olderText.includes(en('userTracking.toggle')), false)
    assert.equal(switchInput(olderPage), null)
  } finally {
    Reflect.deleteProperty(globalThis, 'sessionStorage')
  }
})
/* The settings page used to be one scroll: every answer sat above or below every other
   answer. The five tabs are the structural fix, and the failure mode is a panel that draws
   on the wrong tab (or all tabs), which element text alone can catch. The cached /status
   answer is the same paint the page already uses; the tab key is the same store. */
test('the settings page opens on Overview and draws one tab panel at a time', () => {
  const store = new Map()
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  }
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true })
  const status = {
    ok: true,
    version: '0.9.0',
    routes: { '/v1': null },
    metrics: { requests: 0, promptTokens: 0, completionTokens: 0 },
    userTracking: { enabled: true, id: 'dsh-abc123' },
  }
  /** Open a named panel through the same key the page writes on a click. */
  const open = (id) => {
    writeCachedTab(id)
    return elementText(PageBody({ t: en, seat: 'settings' })).join(' ')
  }
  try {
    assert.equal(writeCachedStatus(status), true)

    // A fresh page lands on Overview: money and recent traffic are the default answer.
    store.delete(storageKeys.tab)
    assert.equal(readCachedTab(), 'overview')
    const overview = PageBody({ t: en, seat: 'settings' })
    const overviewText = elementText(overview).join(' ')
    for (const id of settingsTabIds) {
      assert.ok(overviewText.includes(en('settings.tab.' + id)), 'the strip names ' + id)
    }
    assert.ok(overviewText.includes(en('savings.caption')), 'Overview carries the spend section')
    assert.ok(overviewText.includes(en('recent.caption')), 'Overview carries the recent feed')
    assert.equal(overviewText.includes(en('mounts.caption')), false, 'Endpoints stays closed')
    assert.equal(overviewText.includes(en('providers.caption')), false, 'Routing stays closed')
    assert.equal(overviewText.includes(en('provider.facts.caption')), false, 'Provider list stays closed')
    assert.equal(overviewText.includes(en('userTracking.caption')), false, 'Privacy stays closed')

    // The ARIA link points at the panel, and the selected label is the one tab stop.
    const tablist = findElementWhere(overview, (node) => node.props && node.props.role === 'tablist')
    assert.ok(tablist !== null, 'the strip is a tablist')
    const selected = findElementWhere(
      overview,
      (node) => node.props && node.props.role === 'tab' && node.props['aria-selected'] === true,
    )
    assert.ok(selected !== null, 'one tab is selected')
    assert.equal(selected.props['aria-controls'], 'openrouter-plus-settings-panel')
    const panel = findElementWhere(overview, (node) => node.props && node.props.role === 'tabpanel')
    assert.equal(panel.props['aria-labelledby'], 'openrouter-plus-tab-overview')

    // Each panel draws its own sections and nobody else's.
    const routing = open('routing')
    assert.ok(routing.includes(en('routing.caption')), 'Routing draws its defaults')
    assert.equal(routing.includes(en('mounts.caption')), false)
    assert.equal(routing.includes(en('recent.caption')), false)

    const endpoints = open('endpoints')
    assert.ok(endpoints.includes(en('mounts.caption')), 'Endpoints draws the pinned base URLs')
    assert.ok(endpoints.includes(en('providers.caption')), 'Endpoints draws the routes')
    assert.equal(endpoints.includes(en('routing.caption')), false)

    const display = open('display')
    assert.ok(display.includes(en('provider.facts.caption')), 'Provider list draws its own section')
    assert.ok(display.includes(en('provider.facts.unavailable')), 'a Host without the route says so')
    assert.equal(display.includes(en('userTracking.caption')), false)

    const privacy = open('privacy')
    assert.ok(privacy.includes(en('userTracking.caption')), 'Privacy draws the switch section')
    assert.ok(privacy.includes(en('userTracking.toggle')), 'and the switch itself')
    assert.equal(privacy.includes(en('provider.facts.caption')), false)

    // A remembered tab from another build is not trusted, and the fallback is Overview.
    store.set(storageKeys.tab, 'not-a-tab')
    assert.equal(readCachedTab(), 'overview')
    // A write of an unknown id is refused rather than stored.
    assert.equal(writeCachedTab('not-a-tab'), false)
    assert.equal(store.get(storageKeys.tab), 'not-a-tab')
  } finally {
    Reflect.deleteProperty(globalThis, 'sessionStorage')
  }
})
/* The Overview prints a headline amount at two decimals. A real sub-cent bill must not
   read as "$0.00" (the exact rule usdText already keeps), and a zero-cost bucket must not
   draw a bar. Both are pure formatters, so the review's two findings are pinned directly. */
test('a sub-cent headline is not zero, and a zero-cost preset draws no bar', () => {
  assert.equal(usdHeadline(en, 0.004), '< $0.01')
  assert.equal(usdHeadline(en, 0), '$0.00')
  assert.equal(usdHeadline(en, 0.02), '$0.02')
  assert.equal(usdHeadline(en, null), en('usage.notReported'))
  assert.equal(usdHeadline(zh, 0.004), '< $0.01')

  assert.equal(costBarWidth(0, 58), 0, 'a zero bucket draws nothing')
  assert.equal(costBarWidth(null, 58), 0, 'an unreported cost draws nothing')
  assert.equal(costBarWidth(0.09, 58), 2, 'a tiny real cost keeps a sliver')
  assert.equal(costBarWidth(29, 58), 50)
  assert.equal(costBarWidth(58, 0), 0, 'no leading cost means no bar')
  assert.equal(costBarWidth(1, 58), 2)
})

test('a model carrying an OpenRouter preset makes every routing cell read-only', () => {
  assert.equal(openRouterPresetSlug('google/gemini-helium@preset/setu-flex'), 'setu-flex')
  assert.equal(openRouterPresetSlug('@preset/setu-flex'), 'setu-flex')
  assert.equal(openRouterPresetSlug('google/gemini-helium'), '')
  assert.equal(openRouterPresetSlug(undefined), '')

  const cells = chipRootCells(en, {
    presetLabel: (id) => en('preset.' + id),
    activePreset: 'standard',
    switchingPreset: false,
    floor: 'eight-bit-up',
    provider: { tag: 'relace/fp4', name: 'Relace', tier: 'standard', precision: 'fp4' },
    orPreset: 'setu-flex',
  })
  assert.deepEqual(cells.map((cell) => cell.facet), ['tier', 'precision', 'provider'])
  assert.deepEqual(cells.map((cell) => cell.disabled), [true, true, true], 'the preset outranks a pin, so Provider locks too')
  assert.deepEqual(cells.map((cell) => cell.value), ['Set by preset', 'Set by preset', 'Set by preset'])

  assert.deepEqual(chipBadgeParts(en, 'Standard', { floor: 'any' }, null, 'setu-flex'), {
    label: 'Preset',
    precision: '\u00b7 setu-flex',
  })
})

test('normalizeToolsState reads the catalog, the default set and the Session choice', () => {
  const state = normalizeToolsState({
    ok: true,
    catalog: [
      {
        id: 'openrouter:web_search',
        name: 'Web search',
        summary: 'Search',
        supportedApiFormats: ['chat-completions', 'bogus'],
        parametersSchema: { type: 'object', properties: { engine: { type: 'string', enum: ['auto', 'parallel'] } } },
        docsUrl: 'https://openrouter.ai/docs',
      },
      { id: 'not-a-tool', name: 'Nope' },
      { id: 'openrouter:datetime', name: 'Datetime' },
    ],
    default: ['openrouter:web_search', 'bad'],
    parameters: { 'openrouter:web_search': { engine: 'parallel' }, bad: { x: 1 } },
    chosen: null,
    effective: ['openrouter:web_search'],
    inherited: true,
    fetchedAt: 123,
    catalogError: '',
  })
  assert.equal(state.catalog.length, 2)
  assert.deepEqual(state.catalog[0].supportedApiFormats, ['chat-completions'])
  assert.deepEqual(state.default, ['openrouter:web_search'])
  assert.deepEqual(state.parameters, { 'openrouter:web_search': { engine: 'parallel' } })
  assert.equal(state.chosen, null)
  assert.equal(state.inherited, true)
  assert.deepEqual(state.effective, ['openrouter:web_search'])
  assert.equal(state.fetchedAt, 123)
  assert.equal(normalizeToolsState({ ok: false }), null)
  assert.equal(normalizeToolsState(null), null)
})

test('toolsCellValue names the effective set, and toolsFacetRows marks unsupported tools', () => {
  const state = normalizeToolsState({
    ok: true,
    catalog: [
      { id: 'openrouter:web_search', name: 'Web search', supportedApiFormats: ['chat-completions'] },
      { id: 'openrouter:datetime', name: 'Datetime', supportedApiFormats: ['chat-completions'] },
      { id: 'openrouter:shell', name: 'Shell', supportedApiFormats: ['responses'] },
    ],
    default: ['openrouter:web_search'],
    chosen: ['openrouter:web_search', 'openrouter:datetime'],
    effective: ['openrouter:web_search', 'openrouter:datetime'],
    inherited: false,
  })
  assert.equal(toolsCellValue(en, state), 'Web search +1')
  assert.equal(toolsCellValue(en, { ...state, effective: [] }), 'Off')
  assert.equal(toolsCellValue(en, { ...state, effective: ['openrouter:datetime'] }), 'Datetime')
  assert.equal(toolsCellValue(zh, state), 'Web search 等 1 项')

  const rows = toolsFacetRows(en, {
    catalog: state.catalog,
    default: state.default,
    effective: state.effective,
    inherited: false,
    api: 'openai-completions',
  })
  assert.equal(rows[0].label, 'Profile default (Web search)')
  assert.equal(rows[0].selected, false)
  assert.equal(rows[1].label, 'Off')
  assert.equal(rows[1].selected, false)
  const search = rows.find((row) => row.value === 'openrouter:web_search')
  assert.equal(search.selected, true)
  assert.equal(search.disabled, false)
  const shell = rows.find((row) => row.value === 'openrouter:shell')
  assert.equal(shell.disabled, true)
  assert.match(shell.hint, /Not supported/)
})

test('toolsPostBody sends null for inherit and an array for a set', () => {
  assert.deepEqual(toolsPostBody('s1', null), { session: 's1', tools: null })
  assert.deepEqual(toolsPostBody('s1', ['openrouter:web_search']), { session: 's1', tools: ['openrouter:web_search'] })
  assert.deepEqual(toolsPostBody('s1', []), { session: 's1', tools: [] })
})

test('toolParamFields maps a JSON schema to form controls', () => {
  const fields = toolParamFields({
    type: 'object',
    properties: {
      engine: { type: 'string', enum: ['auto', 'parallel'] },
      max_uses: { type: 'integer', minimum: 1, maximum: 10 },
      forward_transcript: { type: 'boolean' },
      timezone: { type: 'string' },
      allowed_domains: { type: 'array', items: { type: 'string' } },
      reasoning: { type: 'object', properties: { effort: { type: 'string' } } },
    },
  })
  assert.deepEqual(fields.map((field) => [field.key, field.kind]), [
    ['engine', 'enum'],
    ['max_uses', 'number'],
    ['forward_transcript', 'boolean'],
    ['timezone', 'string'],
    ['allowed_domains', 'list'],
    ['reasoning', 'json'],
  ])
  assert.deepEqual(fields[0].options, ['auto', 'parallel'])
  assert.equal(fields[1].min, 1)
  assert.equal(fields[1].max, 10)
  assert.equal(fields[1].integer, true)
  assert.equal(toolParamText(['a', 'b']), 'a, b')
  assert.deepEqual(toolParamList('a, b ,, c'), ['a', 'b', 'c'])
})

test('normalizeServerToolsDraft drops bad ids and empty parameter objects', () => {
  const draft = normalizeServerToolsDraft({
    default: ['openrouter:web_search', 'bad', 'openrouter:web_search'],
    parameters: {
      'openrouter:web_search': { engine: 'parallel' },
      'openrouter:datetime': {},
      bad: { x: 1 },
    },
  })
  assert.deepEqual(draft.default, ['openrouter:web_search'])
  assert.deepEqual(draft.parameters, { 'openrouter:web_search': { engine: 'parallel' } })
})

test('toolParamControl renders the right control for each schema kind', () => {
  const tool = { id: 'openrouter:web_search', name: 'Web search' }
  const enumControl = toolParamControl(en, tool, { key: 'engine', kind: 'enum', options: ['auto', 'parallel'] }, 'parallel', undefined, false, () => {}, () => {})
  assert.equal(typeof enumControl.type, 'function')
  assert.equal(enumControl.props.value, 'parallel')
  assert.deepEqual(enumControl.props.options.map((option) => option.value), ['', 'auto', 'parallel'])

  const boolControl = toolParamControl(en, tool, { key: 'forward_transcript', kind: 'boolean' }, true, undefined, false, () => {}, () => {})
  assert.equal(boolControl.type, 'input')
  assert.equal(boolControl.props.type, 'checkbox')
  assert.equal(boolControl.props.checked, true)

  const numberControl = toolParamControl(en, tool, { key: 'max_uses', kind: 'number', min: 1, max: 10, integer: true }, 3, undefined, false, () => {}, () => {})
  assert.equal(numberControl.props.type, 'number')
  assert.equal(numberControl.props.value, '3')

  const listControl = toolParamControl(en, tool, { key: 'allowed_domains', kind: 'list' }, undefined, 'a.com, b.com', false, () => {}, () => {})
  assert.equal(listControl.props.type, 'text')
  assert.equal(listControl.props.value, 'a.com, b.com')

  const jsonControl = toolParamControl(en, tool, { key: 'reasoning', kind: 'json' }, undefined, '{"effort":"high"}', false, () => {}, () => {})
  assert.equal(jsonControl.type, 'textarea')
  assert.equal(jsonControl.props.value, '{"effort":"high"}')
})

test('serverToolsRows renders the catalog, the default checkbox and the parameter fields', () => {
  const state = normalizeToolsState({
    ok: true,
    catalog: [
      {
        id: 'openrouter:web_search',
        name: 'Web search',
        summary: 'Search the web',
        supportedApiFormats: ['chat-completions'],
        parametersSchema: {
          type: 'object',
          properties: {
            engine: { type: 'string', enum: ['auto', 'parallel'] },
            max_uses: { type: 'integer', minimum: 1 },
          },
        },
        docsUrl: 'https://openrouter.ai/docs',
      },
    ],
    default: ['openrouter:web_search'],
    parameters: { 'openrouter:web_search': { engine: 'parallel' } },
  })
  const rows = serverToolsRows(en, {
    data: state,
    draft: { default: ['openrouter:web_search'], parameters: { 'openrouter:web_search': { engine: 'parallel' } } },
    rawText: {},
    busy: false,
  })
  assert.equal(rows.length, 2)
  const toolRow = rows[0]
  const checkbox = toolRow.children[0].children[0].children[0]
  assert.equal(checkbox.props.type, 'checkbox')
  assert.equal(checkbox.props.checked, true)
  const params = rows[1]
  assert.equal(params.children[0].children[0], 'Parameters')
  assert.equal(params.children[1].length, 2)
  assert.equal(params.children[1][0].children[0].children[0], 'engine')
})

test('the Server tools panel renders its loading state and the tab is registered', () => {
  const panel = ServerToolsPanel({ t: en })
  assert.equal(panel.type, 'section')
  assert.equal(panel.children[0].children[0], 'Server tools')
  assert.equal(panel.children[2].children[0], 'Provider')
  assert.equal(panel.children[3].children[0], 'Loading server tools\u2026')
  assert.equal(settingsTabIds.includes('tools'), true)
  assert.equal(dictionaries.en['settings.tab.tools'], 'Server tools')
  assert.equal(dictionaries.zh['settings.tab.tools'], '\u670d\u52a1\u5668\u5de5\u5177')
})

test('RouterPlus routing state and menu rows retain defaults, choice, and pin', () => {
  const state = normalizeRouterPlusRoutingState({
    ok: true, provider: 'routerplus', preset: 'cheapest', chosen: { preset: 'cheapest' },
    default: { preset: 'auto', maxPrice: { prompt: 2 } }, presets: ['auto', 'cheapest'],
    pin: { tag: 'provider-a', name: 'Provider A' }, maxPrice: { prompt: 1.5 },
  })
  assert.equal(state.chosenPreset, 'cheapest')
  assert.deepEqual(state.pin, { tag: 'provider-a', name: 'Provider A' })
  assert.deepEqual(state.maxPrice, { prompt: 1.5 })
  const cells = routerPlusRootCells(en, { activePreset: state.preset, pin: state.pin, presetLabel: (id) => en('routerplus.preset.' + id), tools: { effective: [] } })
  assert.deepEqual(cells.map((cell) => cell.facet), ['routing', 'provider', 'tools'])
  assert.equal(cells[1].value, 'Provider A')
  const rows = routerPlusRoutingRows(en, { defaultPreset: state.default.preset, chosenPreset: state.chosenPreset, presets: state.presets })
  assert.deepEqual(rows.map((row) => row.value), ['', 'auto', 'cheapest'])
  assert.equal(rows[2].selected, true)
  assert.deepEqual(routerPlusBadgeParts(en, 'Cheapest', state.pin), { label: 'Cheapest', precision: '· Provider A' })
  assert.equal(normalizeRouterPlusRoutingState({ ok: false }), null)
  assert.deepEqual(routerPlusRoutingBody('s', 'model', { pin: null, preset: '', maxPrice: { prompt: 3 } }), { session: 's', model: 'model', pin: null, preset: null, maxPrice: { prompt: 3 } })
})

test('RouterPlus provider selection and tool requests remain isolated', () => {
  const data = normalizeTargets({ sources: [{ key: 'rp', baseURL: 'https://router.plus/v1' }], custom: [{ id: 'one', route: 'rp', upstream: 'https://example.com/v1', provider: 'routerplus' }] })
  assert.equal(providerKindForRoute(data, 'rp'), 'routerplus')
  assert.equal(providerKindForRoute(data, 'other'), 'openrouter')
  assert.equal(toolsQuery('a b', 'routerplus'), '?session=a%20b&provider=routerplus')
  assert.deepEqual(toolsConfigBody('routerplus', { default: ['tako:search', 'openrouter:web'], parameters: { 'tako:search': { count: 2 } } }), { provider: 'routerplus', serverTools: { default: ['tako:search'], parameters: { 'tako:search': { count: 2 } } } })
  assert.deepEqual(parseMaxPriceInputs('1.25', ''), { ok: true, maxPrice: { prompt: 1.25 } })
  assert.deepEqual(parseMaxPriceInputs('', ''), { ok: true, maxPrice: null })
  assert.equal(parseMaxPriceInputs('-1', '0').ok, false)
})

test('RouterPlus chip and route strip render the provider branch', () => {
  const data = normalizeTargets({ sources: [{ key: 'rp', baseURL: 'https://relay.local/v1', targetId: 'one', provider: 'routerplus' }], custom: [{ id: 'one', route: 'rp', upstream: 'https://router.plus/v1', provider: 'routerplus' }] })
  const feed = { snapshot: () => ({ data, origin: 'https://relay.local' }), subscribe: () => () => {} }
  const chip = TierChip({ t: en, feed, sessionId: 'session', useProjection: () => ({ next: { provider: 'rp', model: 'vendor/model' } }) })
  assert.equal(chip.type, 'div')
  assert.equal(chip.children[0].children[0].children[0], 'Auto')
  assert.equal(TierChip({ t: en, feed, sessionId: '', useProjection: () => ({ next: { provider: 'rp', model: 'vendor/model' } }) }), null)
  const strip = ProviderRouteStrip({ t: en, feed, provider: { provider: 'rp', settingsNs: 'llm-pi-ai' } })
  const select = findElement(strip, 'select')
  assert.equal(select.props.value, 'routerplus')
  assert.ok(elementText(strip).includes('Routed via Router Plus. Select routing in the composer.'))
})

test('the RouterPlus chip reads Session state with an empty same-origin origin', () => {
  assert.equal(routerPlusChipReadable({ origin: '' }, true, 'session'), true)
  assert.equal(routerPlusChipReadable({ origin: 'https://relay.local' }, true, 'session'), true)
  assert.equal(routerPlusChipReadable({ origin: null }, true, 'session'), false)
  assert.equal(routerPlusChipReadable({ origin: '' }, false, 'session'), false)
  assert.equal(routerPlusChipReadable({ origin: '' }, true, ''), false)
})

test('changing an attached route provider posts its existing target identity', async () => {
  const data = normalizeTargets({ sources: [{ key: 'rp', baseURL: 'https://relay.local/v1', targetId: 'custom', provider: 'openrouter' }], custom: [{ id: 'custom', route: 'rp', upstream: 'https://gateway.example/v1', provider: 'openrouter' }] })
  const changed = normalizeTargets({ sources: [{ key: 'rp', baseURL: 'https://relay.local/v1', targetId: 'custom', provider: 'routerplus' }], custom: [{ id: 'custom', route: 'rp', upstream: 'https://gateway.example/v1', provider: 'routerplus' }] })
  let publish
  const published = new Promise((resolve) => { publish = resolve })
  const feed = { snapshot: () => ({ data, origin: 'https://relay.local' }), subscribe: () => () => {}, probe: async () => 'https://relay.local', readTargets: async () => changed, publish: () => publish() }
  const original = globalThis.fetch
  let request
  globalThis.fetch = async (url, init) => { request = { url, init }; return { ok: true, json: async () => ({ ok: true }) } }
  try {
    const strip = ProviderRouteStrip({ t: en, feed, provider: { provider: 'rp', settingsNs: 'llm-pi-ai' } })
    findElement(strip, 'select').props.onChange({ target: { value: 'routerplus' } })
    assert.match(request.url, /\/routes\/attach$/)
    assert.deepEqual(JSON.parse(request.init.body), { route: 'rp', upstream: 'https://gateway.example/v1', provider: 'routerplus', id: 'custom' })
    assert.ok(request.init.headers['x-oorp-client'])
    await published
  } finally {
    globalThis.fetch = original
  }
})
