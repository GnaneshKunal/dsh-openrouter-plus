import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ROUTERPLUS_PUBLIC_TOOLS_URL,
  ROUTERPLUS_TOOL_DEFINITIONS,
  ROUTERPLUS_TOOL_IDS,
  fetchRouterPlusToolsCatalog,
  isRouterPlusToolId,
  normalizeRouterPlusToolParameters,
  parseRouterPlusToolsCatalog,
} from '../lib/routerplus-tools.js'

const definitionsById = new Map(ROUTERPLUS_TOOL_DEFINITIONS.map((tool) => [tool.id, tool]))

const liveCatalog = {
  gateway: 'https://api.routerplus.com/v1',
  tools: [
    {
      id: 'tako-search',
      name: 'Tako Search Live',
      provider: 'tako',
      kind: 'server_tool',
      call: 'tako:search',
      prices: [{ usd: '0.007', unit: 'call' }],
      free: false,
      docs: 'https://app.routerplus.com/docs/tako-search',
    },
    {
      id: 'parallel-search',
      name: 'Parallel Search',
      provider: 'parallel',
      kind: 'server_tool',
      call: 'parallel:search',
      prices: [
        { usd: '0.001', unit: 'call', variant: 'turbo or fast' },
        { usd: '0.005', unit: 'call', variant: 'basic or advanced' },
      ],
      free: true,
      docs: 'https://app.routerplus.com/docs/parallel-search',
    },
    {
      id: 'parallel-extract',
      name: 'Parallel Extract',
      provider: 'parallel',
      kind: 'server_tool',
      call: 'parallel:extract',
      prices: 'bad',
      free: 'yes',
      docs: 'ftp://example.com/extract',
    },
    {
      id: 'parallel-image-search',
      name: 'Parallel Image Search',
      provider: 'parallel',
      kind: 'server_tool',
      call: 'parallel:image_search',
      prices: [{ usd: '0.001', unit: 'call', variant: 'fast' }],
      free: false,
      docs: 'https://app.routerplus.com/docs/parallel-search',
    },
    {
      id: 'parallel-place-search',
      name: 'Parallel Place Search',
      provider: 'parallel',
      kind: 'server_tool',
      call: 'parallel:place_search',
      prices: [{ usd: '0.001', unit: 'call', variant: 'fast' }],
      free: false,
      docs: 'https://app.routerplus.com/docs/parallel-search',
    },
    {
      id: 'parallel-decisions',
      name: 'Parallel Decisions (tool)',
      provider: 'parallel',
      kind: 'server_tool',
      call: 'parallel:decisions',
      prices: [{ usd: '0.001', unit: 'call', variant: '1 to 20 questions' }, null, 'bad'],
      free: true,
      docs: 'https://app.routerplus.com/docs/parallel-search',
    },
    {
      id: 'parallel-research',
      name: 'Parallel Research',
      provider: 'parallel',
      kind: 'server_tool',
      call: 'parallel:research',
      prices: [
        { usd: '0.01', unit: 'call', variant: 'low effort' },
        { usd: '0.05', unit: 'call', variant: 'medium effort' },
      ],
      free: false,
      docs: 'https://app.routerplus.com/docs/parallel-research',
    },
    {
      id: 'parallel-tasks',
      name: 'Parallel Task runs',
      provider: 'parallel',
      kind: 'route',
      call: 'POST /v1/parallel/tasks/runs',
      prices: [{ usd: '0.005', unit: 'run', variant: 'lite' }],
      free: false,
      docs: 'https://app.routerplus.com/docs/parallel-tasks',
    },
    {
      id: 'route-with-tool-call',
      name: 'Route with a tool call',
      kind: 'route',
      call: 'tako:search',
      free: true,
    },
    {
      id: 'unknown-server-tool',
      name: 'Unknown',
      kind: 'server_tool',
      call: 'parallel:unknown',
      free: false,
    },
    {
      id: 'parallel-search-duplicate',
      name: 'Duplicate Search',
      kind: 'server_tool',
      call: 'parallel:search',
      prices: [{ usd: '9', unit: 'call' }],
      free: false,
    },
    null,
    'not a row',
    {},
  ],
}

function assertIntegerField(field, { minimum, maximum, default: fallback }) {
  assert.equal(field.type, 'integer')
  assert.equal(field.minimum, minimum)
  assert.equal(field.maximum, maximum)
  assert.equal(field.default, fallback)
}

function assertEnumField(field, values, fallback) {
  assert.equal(field.type, 'string')
  assert.deepEqual(field.enum, values)
  assert.equal(field.default, fallback)
}

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return { ok, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) }
}

test('exports the RouterPlus tool ids and public catalog URL', () => {
  assert.equal(ROUTERPLUS_PUBLIC_TOOLS_URL, 'https://app.routerplus.com/api/tools.json')
  assert.deepEqual(ROUTERPLUS_TOOL_IDS, [
    'tako:search',
    'parallel:search',
    'parallel:extract',
    'parallel:image_search',
    'parallel:place_search',
    'parallel:decisions',
    'parallel:research',
  ])
  for (const id of ROUTERPLUS_TOOL_IDS) assert.equal(isRouterPlusToolId(id), true)
  assert.equal(isRouterPlusToolId('parallel:research '), false)
  assert.equal(isRouterPlusToolId('TAKO:SEARCH'), false)
  assert.equal(isRouterPlusToolId('parallel:task'), false)
  assert.equal(isRouterPlusToolId(null), false)
  assert.equal(isRouterPlusToolId(7), false)
})

test('defines all seven tools with docs and renderable schemas', () => {
  assert.equal(ROUTERPLUS_TOOL_DEFINITIONS.length, 7)
  assert.deepEqual(ROUTERPLUS_TOOL_DEFINITIONS.map((tool) => tool.id), ROUTERPLUS_TOOL_IDS)
  for (const tool of ROUTERPLUS_TOOL_DEFINITIONS) {
    assert.deepEqual(Object.keys(tool).sort(), ['docsUrl', 'id', 'name', 'parametersSchema', 'summary'])
    assert.equal(typeof tool.name, 'string')
    assert.ok(tool.name.length > 0)
    assert.equal(typeof tool.summary, 'string')
    assert.ok(tool.summary.length > 0)
    assert.match(tool.docsUrl, /^https:\/\/app\.routerplus\.com\/docs\//)
    assert.equal(tool.parametersSchema.type, 'object')
    assert.equal(tool.parametersSchema.additionalProperties, false)
    assert.equal(typeof tool.parametersSchema.properties, 'object')
  }
  assert.equal(definitionsById.get('tako:search').docsUrl, 'https://app.routerplus.com/docs/tako-search')
  assert.equal(definitionsById.get('parallel:research').docsUrl, 'https://app.routerplus.com/docs/parallel-research')
})

test('tako:search schema lists its accepted fields and bounds', () => {
  const props = definitionsById.get('tako:search').parametersSchema.properties
  assert.deepEqual(Object.keys(props).sort(), ['count', 'effort', 'max_uses', 'sources'])
  assertIntegerField(props.max_uses, { minimum: 1, maximum: 10, default: 5 })
  assertIntegerField(props.count, { minimum: 1, maximum: 5, default: 3 })
  assertEnumField(props.effort, ['instant', 'fast'], 'fast')
  assert.equal(props.sources.type, 'array')
  assert.deepEqual(props.sources.items, { type: 'string', enum: ['data', 'web'] })
  assert.equal(props.sources.minItems, 1)
  assert.equal(props.sources.uniqueItems, true)
  assert.deepEqual(props.sources.default, ['data', 'web'])
})

test('parallel:search schema lists its accepted fields and bounds', () => {
  const props = definitionsById.get('parallel:search').parametersSchema.properties
  assert.deepEqual(Object.keys(props).sort(), ['max_results', 'max_uses', 'mode'])
  assertIntegerField(props.max_uses, { minimum: 1, maximum: 10, default: 5 })
  assertEnumField(props.mode, ['turbo', 'fast', 'basic', 'advanced'], 'fast')
  assertIntegerField(props.max_results, { minimum: 1, maximum: 10, default: 5 })
})

test('parallel:extract schema lists its accepted fields and bounds', () => {
  const props = definitionsById.get('parallel:extract').parametersSchema.properties
  assert.deepEqual(Object.keys(props).sort(), ['max_urls', 'max_uses'])
  assertIntegerField(props.max_uses, { minimum: 1, maximum: 10, default: 3 })
  assertIntegerField(props.max_urls, { minimum: 1, maximum: 5, default: 3 })
})

test('image and place search schemas list their accepted fields and bounds', () => {
  for (const id of ['parallel:image_search', 'parallel:place_search']) {
    const props = definitionsById.get(id).parametersSchema.properties
    assert.deepEqual(Object.keys(props).sort(), ['max_results', 'max_uses', 'mode'])
    assertIntegerField(props.max_uses, { minimum: 1, maximum: 10, default: 3 })
    assertEnumField(props.mode, ['fast', 'advanced'], 'fast')
    assertIntegerField(props.max_results, { minimum: 1, maximum: 20, default: 10 })
  }
})

test('parallel:decisions schema lists its accepted fields and bounds', () => {
  const props = definitionsById.get('parallel:decisions').parametersSchema.properties
  assert.deepEqual(Object.keys(props).sort(), ['max_questions', 'max_uses'])
  assertIntegerField(props.max_uses, { minimum: 1, maximum: 10, default: 3 })
  assertIntegerField(props.max_questions, { minimum: 1, maximum: 20, default: 10 })
})

test('parallel:research schema lists its accepted fields and bounds', () => {
  const schema = definitionsById.get('parallel:research').parametersSchema
  const props = schema.properties
  assert.deepEqual(Object.keys(props).sort(), ['max_effort', 'max_uses'])
  assertIntegerField(props.max_uses, { minimum: 1, maximum: 3, default: 1 })
  assertEnumField(props.max_effort, ['low', 'medium'], 'medium')
  assert.match(schema.description, /100 seconds/)
  assert.match(schema.description, /30s at low effort/)
  assert.match(schema.description, /50s at medium effort/)
})

test('normalizeRouterPlusToolParameters rejects unknown ids and non-objects', () => {
  for (const value of [null, undefined, [], 'x', 1, true, () => {}]) {
    assert.equal(normalizeRouterPlusToolParameters('tako:search', value), null)
  }
  assert.equal(normalizeRouterPlusToolParameters('unknown:tool', { max_uses: 2 }), null)
  assert.equal(normalizeRouterPlusToolParameters(null, { max_uses: 2 }), null)
  assert.equal(normalizeRouterPlusToolParameters('tako:search', {}), null)
})

test('normalizeRouterPlusToolParameters accepts every tool\'s valid fields', () => {
  const cases = [
    ['tako:search', { max_uses: 10, sources: ['data', 'web'], count: 5, effort: 'instant' }],
    ['parallel:search', { max_uses: 10, mode: 'advanced', max_results: 10 }],
    ['parallel:extract', { max_uses: 10, max_urls: 5 }],
    ['parallel:image_search', { max_uses: 10, mode: 'advanced', max_results: 20 }],
    ['parallel:place_search', { max_uses: 10, mode: 'fast', max_results: 20 }],
    ['parallel:decisions', { max_uses: 10, max_questions: 20 }],
    ['parallel:research', { max_uses: 3, max_effort: 'low' }],
  ]
  for (const [id, input] of cases) {
    const result = normalizeRouterPlusToolParameters(id, input)
    assert.deepEqual(result, input)
    assert.notEqual(result, input)
    assert.equal(Object.getPrototypeOf(result), Object.prototype)
  }
  const takoInput = { sources: ['web', 'data'] }
  const tako = normalizeRouterPlusToolParameters('tako:search', takoInput)
  assert.notEqual(tako.sources, takoInput.sources)
})

test('normalizeRouterPlusToolParameters accepts all allowed enum values', () => {
  for (const mode of ['turbo', 'fast', 'basic', 'advanced']) {
    assert.deepEqual(normalizeRouterPlusToolParameters('parallel:search', { mode }), { mode })
  }
  for (const mode of ['fast', 'advanced']) {
    assert.deepEqual(normalizeRouterPlusToolParameters('parallel:image_search', { mode }), { mode })
    assert.deepEqual(normalizeRouterPlusToolParameters('parallel:place_search', { mode }), { mode })
  }
  for (const effort of ['instant', 'fast']) {
    assert.deepEqual(normalizeRouterPlusToolParameters('tako:search', { effort }), { effort })
  }
  for (const max_effort of ['low', 'medium']) {
    assert.deepEqual(normalizeRouterPlusToolParameters('parallel:research', { max_effort }), { max_effort })
  }
})

test('normalizeRouterPlusToolParameters drops unknown fields and keeps valid ones', () => {
  const cases = [
    ['tako:search', { max_uses: 4, count: 99, effort: 'deep', extra: true }, { max_uses: 4 }],
    ['parallel:search', { max_uses: 2, mode: 'slow', max_results: 5, full_content: true }, { max_uses: 2, max_results: 5 }],
    ['parallel:extract', { max_uses: 2, max_urls: 0, source_policy: 'x' }, { max_uses: 2 }],
    ['parallel:image_search', { max_uses: 2, mode: 'turbo', max_results: 21 }, { max_uses: 2 }],
    ['parallel:place_search', { max_uses: 2, mode: 'fast', max_results: 10, location: 'x' }, { max_uses: 2, mode: 'fast', max_results: 10 }],
    ['parallel:decisions', { max_uses: 2, max_questions: 21, mode: 'fast' }, { max_uses: 2 }],
    ['parallel:research', { max_uses: 2, max_effort: 'high', tools: [] }, { max_uses: 2 }],
  ]
  for (const [id, input, expected] of cases) {
    assert.deepEqual(normalizeRouterPlusToolParameters(id, input), expected)
  }
})

test('normalizeRouterPlusToolParameters rejects invalid types and out-of-range values', () => {
  const cases = [
    ['tako:search', { max_uses: 0 }],
    ['tako:search', { max_uses: 11 }],
    ['tako:search', { max_uses: 2.5 }],
    ['tako:search', { max_uses: '5' }],
    ['tako:search', { count: 0 }],
    ['tako:search', { count: 6 }],
    ['tako:search', { effort: 'deep' }],
    ['parallel:search', { max_uses: 11 }],
    ['parallel:search', { mode: 'slow' }],
    ['parallel:search', { max_results: 11 }],
    ['parallel:extract', { max_uses: 0 }],
    ['parallel:extract', { max_urls: 6 }],
    ['parallel:image_search', { max_uses: 11 }],
    ['parallel:image_search', { mode: 'turbo' }],
    ['parallel:image_search', { max_results: 21 }],
    ['parallel:place_search', { max_uses: 11 }],
    ['parallel:place_search', { mode: 'turbo' }],
    ['parallel:place_search', { max_results: 0 }],
    ['parallel:decisions', { max_uses: 11 }],
    ['parallel:decisions', { max_questions: 0 }],
    ['parallel:decisions', { mode: 'fast' }],
    ['parallel:research', { max_uses: 4 }],
    ['parallel:research', { max_uses: 0 }],
    ['parallel:research', { max_effort: 'high' }],
  ]
  for (const [id, input] of cases) {
    assert.equal(normalizeRouterPlusToolParameters(id, input), null)
  }
})

test('tako:search sources must be a non-empty unique list of data and web', () => {
  assert.deepEqual(normalizeRouterPlusToolParameters('tako:search', { sources: ['web'] }), { sources: ['web'] })
  assert.deepEqual(normalizeRouterPlusToolParameters('tako:search', { sources: ['web', 'data'] }), { sources: ['web', 'data'] })
  for (const sources of [[], ['data', 'data'], ['web', 'web'], ['data', 'news'], ['data', 1], 'data', null, {}]) {
    assert.equal(normalizeRouterPlusToolParameters('tako:search', { sources }), null)
  }
  const input = { sources: ['data', 'web'] }
  const result = normalizeRouterPlusToolParameters('tako:search', input)
  result.sources.push('data')
  assert.deepEqual(input.sources, ['data', 'web'])
})

test('parallel:research enforces the 100-second combined budget', () => {
  assert.deepEqual(
    normalizeRouterPlusToolParameters('parallel:research', { max_uses: 3, max_effort: 'low' }),
    { max_uses: 3, max_effort: 'low' },
  )
  assert.deepEqual(
    normalizeRouterPlusToolParameters('parallel:research', { max_uses: 2, max_effort: 'medium' }),
    { max_uses: 2, max_effort: 'medium' },
  )
  assert.deepEqual(normalizeRouterPlusToolParameters('parallel:research', { max_uses: 2 }), { max_uses: 2 })
  assert.deepEqual(
    normalizeRouterPlusToolParameters('parallel:research', { max_uses: 4, max_effort: 'low' }),
    { max_effort: 'low' },
  )
  assert.deepEqual(
    normalizeRouterPlusToolParameters('parallel:research', { max_uses: 3, max_effort: 'medium' }),
    { max_uses: 2, max_effort: 'medium' },
  )
  assert.deepEqual(normalizeRouterPlusToolParameters('parallel:research', { max_uses: 3 }), { max_uses: 2 })
  assert.deepEqual(normalizeRouterPlusToolParameters('parallel:research', { max_uses: 3, max_effort: 'high' }), { max_uses: 2 })
})

test('normalizeRouterPlusToolParameters never mutates its input', () => {
  const input = Object.freeze({
    max_uses: 3,
    sources: Object.freeze(['web', 'data']),
    count: 5,
    effort: 'fast',
  })
  assert.deepEqual(normalizeRouterPlusToolParameters('tako:search', input), {
    max_uses: 3,
    sources: ['web', 'data'],
    count: 5,
    effort: 'fast',
  })
  const parsed = JSON.parse('{"max_uses":4,"sources":["data"],"count":99,"effort":"instant","extra":true,"__proto__":{"polluted":true}}')
  const snapshot = JSON.parse(JSON.stringify(parsed))
  const result = normalizeRouterPlusToolParameters('tako:search', parsed)
  assert.deepEqual(result, { max_uses: 4, sources: ['data'], effort: 'instant' })
  assert.deepEqual(parsed, snapshot)
  assert.equal({}.polluted, undefined)
  assert.equal(Object.hasOwn(result, '__proto__'), false)
})

test('parseRouterPlusToolsCatalog adapts live server tools to the OpenRouter catalog shape', () => {
  const parsed = parseRouterPlusToolsCatalog(liveCatalog)
  assert.equal(parsed.total, 7)
  assert.equal(parsed.tools.length, 7)
  assert.deepEqual(parsed.tools.map((tool) => tool.id).sort(), [...ROUTERPLUS_TOOL_IDS].sort())
  for (const tool of parsed.tools) {
    assert.deepEqual(Object.keys(tool).sort(), [
      'defaultEngine',
      'docsUrl',
      'engines',
      'fallbackEngine',
      'free',
      'id',
      'name',
      'parametersSchema',
      'prices',
      'summary',
      'supportedApiFormats',
    ])
    assert.deepEqual(tool.supportedApiFormats, ['chat-completions', 'responses', 'anthropic-messages'])
    assert.deepEqual(tool.engines, [])
    assert.equal(tool.defaultEngine, null)
    assert.equal(tool.fallbackEngine, null)
    const definition = definitionsById.get(tool.id)
    assert.equal(tool.summary, definition.summary)
    assert.deepEqual(tool.parametersSchema, definition.parametersSchema)
  }
  const tako = parsed.tools.find((tool) => tool.id === 'tako:search')
  assert.equal(tako.name, 'Tako Search Live')
  assert.deepEqual(tako.prices, [{ usd: '0.007', unit: 'call' }])
  assert.equal(tako.free, false)
  assert.equal(tako.docsUrl, 'https://app.routerplus.com/docs/tako-search')

  const search = parsed.tools.find((tool) => tool.id === 'parallel:search')
  assert.equal(search.name, 'Parallel Search')
  assert.deepEqual(search.prices, [
    { usd: '0.001', unit: 'call', variant: 'turbo or fast' },
    { usd: '0.005', unit: 'call', variant: 'basic or advanced' },
  ])
  assert.equal(search.free, true)
  assert.equal(search.docsUrl, 'https://app.routerplus.com/docs/parallel-search')

  const extract = parsed.tools.find((tool) => tool.id === 'parallel:extract')
  assert.equal(extract.name, 'Parallel Extract')
  assert.deepEqual(extract.prices, [])
  assert.equal(extract.free, false)
  assert.equal(extract.docsUrl, definitionsById.get('parallel:extract').docsUrl)

  const decisions = parsed.tools.find((tool) => tool.id === 'parallel:decisions')
  assert.equal(decisions.name, 'Parallel Decisions (tool)')
  assert.deepEqual(decisions.prices, [{ usd: '0.001', unit: 'call', variant: '1 to 20 questions' }])
  assert.equal(decisions.free, true)

  const research = parsed.tools.find((tool) => tool.id === 'parallel:research')
  assert.equal(research.docsUrl, 'https://app.routerplus.com/docs/parallel-research')
  assert.deepEqual(research.prices, [
    { usd: '0.01', unit: 'call', variant: 'low effort' },
    { usd: '0.05', unit: 'call', variant: 'medium effort' },
  ])

  tako.prices[0].usd = '9'
  tako.parametersSchema.properties.max_uses.default = 99
  const liveTako = liveCatalog.tools.find((row) => row && row.kind === 'server_tool' && row.call === 'tako:search')
  assert.equal(liveTako.prices[0].usd, '0.007')
  assert.equal(definitionsById.get('tako:search').parametersSchema.properties.max_uses.default, 5)
})

test('parseRouterPlusToolsCatalog accepts raw JSON strings and Buffers', () => {
  const text = JSON.stringify(liveCatalog)
  const fromObject = parseRouterPlusToolsCatalog(liveCatalog)
  assert.deepEqual(parseRouterPlusToolsCatalog(text), fromObject)
  assert.deepEqual(parseRouterPlusToolsCatalog(Buffer.from(text, 'utf8')), fromObject)
})

test('parseRouterPlusToolsCatalog fills defaults for missing live metadata', () => {
  const parsed = parseRouterPlusToolsCatalog({
    tools: [
      { kind: 'server_tool', call: 'parallel:decisions' },
      { kind: 'server_tool', call: 'parallel:research', docsUrl: 'https://example.com/research' },
    ],
  })
  assert.equal(parsed.total, 2)
  const decisions = parsed.tools[0]
  assert.equal(decisions.name, 'Parallel Decisions')
  assert.equal(decisions.docsUrl, definitionsById.get('parallel:decisions').docsUrl)
  assert.deepEqual(decisions.prices, [])
  assert.equal(decisions.free, false)
  assert.equal(parsed.tools[1].docsUrl, 'https://example.com/research')
})

test('parseRouterPlusToolsCatalog ignores routes, unknown calls, duplicates, and invalid metadata', () => {
  const parsed = parseRouterPlusToolsCatalog({
    tools: [
      { kind: 'route', call: 'tako:search', name: 'Route' },
      {
        kind: 'server_tool',
        call: 'tako:search',
        name: 'First',
        prices: [{ usd: '0.007', unit: 'call' }],
        free: false,
        docs: 'https://app.routerplus.com/docs/tako-search',
      },
      { kind: 'server_tool', call: 'tako:search', name: 'Second', prices: [{ usd: '9', unit: 'call' }], free: true },
      { kind: 'server_tool', call: 'parallel:unknown', name: 'Unknown' },
      {
        kind: 'server_tool',
        call: 'parallel:search',
        name: 'Search',
        docs: 'javascript:alert(1)',
        free: 'yes',
        prices: 'bad',
      },
    ],
  })
  assert.deepEqual(parsed.tools.map((tool) => tool.id), ['tako:search', 'parallel:search'])
  assert.equal(parsed.total, 2)
  const tako = parsed.tools[0]
  assert.equal(tako.name, 'First')
  assert.deepEqual(tako.prices, [{ usd: '0.007', unit: 'call' }])
  assert.equal(tako.free, false)
  const search = parsed.tools[1]
  assert.equal(search.name, 'Search')
  assert.equal(search.docsUrl, definitionsById.get('parallel:search').docsUrl)
  assert.deepEqual(search.prices, [])
  assert.equal(search.free, false)
})

test('parseRouterPlusToolsCatalog rejects malformed payloads', () => {
  for (const payload of [{}, { data: [] }, { tools: 'nope' }, [], null, 'null', '"text"']) {
    assert.throws(() => parseRouterPlusToolsCatalog(payload), TypeError)
  }
  assert.throws(() => parseRouterPlusToolsCatalog('{not json'), { name: 'TypeError', message: /JSON/ })
  assert.throws(() => parseRouterPlusToolsCatalog({}), { name: 'TypeError', message: /tools catalog/ })
})

test('parseRouterPlusToolsCatalog enforces the byte cap on raw bodies only', () => {
  const text = JSON.stringify(liveCatalog)
  const exact = Buffer.byteLength(text, 'utf8')
  assert.throws(() => parseRouterPlusToolsCatalog(text, exact - 1), { name: 'TypeError', message: /larger than/ })
  assert.throws(() => parseRouterPlusToolsCatalog(Buffer.from(text, 'utf8'), exact - 1), {
    name: 'TypeError',
    message: /larger than/,
  })
  assert.equal(parseRouterPlusToolsCatalog(text, exact).total, 7)
  assert.equal(parseRouterPlusToolsCatalog(Buffer.from(text, 'utf8'), exact).total, 7)
  assert.equal(parseRouterPlusToolsCatalog(liveCatalog, 1).total, 7)
})

test('fetchRouterPlusToolsCatalog fetches the public catalog without redirects', async () => {
  let seen
  const fetchStub = async (url, init) => {
    seen = { url, init }
    return jsonResponse(liveCatalog)
  }
  const before = Date.now()
  const result = await fetchRouterPlusToolsCatalog({ fetch: fetchStub })
  assert.equal(seen.url, ROUTERPLUS_PUBLIC_TOOLS_URL)
  assert.equal(seen.init.method, 'GET')
  assert.equal(seen.init.redirect, 'manual')
  assert.equal(seen.init.headers.accept, 'application/json')
  assert.ok(seen.init.signal instanceof AbortSignal)
  assert.equal(result.url, ROUTERPLUS_PUBLIC_TOOLS_URL)
  assert.equal(result.tools.length, 7)
  assert.deepEqual(result.tools, parseRouterPlusToolsCatalog(liveCatalog).tools)
  assert.equal(typeof result.fetchedAt, 'number')
  assert.ok(result.fetchedAt >= before)
})

test('fetchRouterPlusToolsCatalog reports network failures', async () => {
  const fetchStub = async () => {
    throw new Error('offline')
  }
  await assert.rejects(
    () => fetchRouterPlusToolsCatalog({ fetch: fetchStub }),
    { message: /could not reach .*tools\.json: offline/ },
  )
})

test('fetchRouterPlusToolsCatalog reports non-2xx answers and redirects', async () => {
  await assert.rejects(
    () => fetchRouterPlusToolsCatalog({ fetch: async () => jsonResponse('{}', { ok: false, status: 503 }) }),
    /answered 503/,
  )
  let calls = 0
  const redirectStub = async () => {
    calls += 1
    return { ok: false, status: 302, text: async () => '' }
  }
  await assert.rejects(() => fetchRouterPlusToolsCatalog({ fetch: redirectStub }), /answered 302/)
  assert.equal(calls, 1)
})

test('fetchRouterPlusToolsCatalog rejects oversize bodies, bad JSON, and non-catalogs', async () => {
  const text = JSON.stringify(liveCatalog)
  await assert.rejects(
    () => fetchRouterPlusToolsCatalog({ fetch: async () => jsonResponse(text), maxBytes: 64 }),
    /more than 64 bytes/,
  )
  await assert.rejects(
    () => fetchRouterPlusToolsCatalog({ fetch: async () => jsonResponse('not json') }),
    /JSON/,
  )
  await assert.rejects(
    () => fetchRouterPlusToolsCatalog({ fetch: async () => jsonResponse({ tools: 'nope' }) }),
    /tools catalog/,
  )
})
