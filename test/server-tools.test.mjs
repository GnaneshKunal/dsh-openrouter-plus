import assert from 'node:assert/strict'
import test from 'node:test'

import {
  apiFormatOf,
  applyServerTools,
  fetchToolsCatalog,
  isServerToolId,
  mergeServerTools,
  normalizeServerTools,
  normalizeToolParameters,
  parseToolsCatalog,
  toolEntries,
  toolSupportsApi,
} from '../lib/server-tools.js'

const catalog = {
  data: [
    {
      id: 'openrouter:web_search',
      name: 'Web search',
      summary: 'Search the web',
      status: 'active',
      supported_api_formats: ['chat-completions', 'responses', 'anthropic-messages'],
      parameters_schema: { type: 'object', properties: { engine: { type: 'string', enum: ['auto', 'parallel'] } } },
      engines: [{ id: 'parallel', executed_by: 'openrouter', data_regions: ['global'] }],
      default_engine: 'native',
      fallback_engine: 'exa',
      docs_url: 'https://openrouter.ai/docs/guides/features/server-tools/web-search',
    },
    {
      id: 'openrouter:datetime',
      name: 'Datetime',
      summary: 'Current time',
      status: 'active',
      supported_api_formats: ['chat-completions'],
      parameters_schema: { type: 'object', properties: { timezone: { type: 'string' } } },
    },
    { id: 'openrouter:retired', name: 'Retired', status: 'retired' },
    { id: 'not-a-server-tool', name: 'Nope', status: 'active' },
    { id: 'openrouter:web_search', name: 'Duplicate', status: 'active' },
  ],
}

test('normalizeServerTools accepts a bare list and drops bad ids', () => {
  const next = normalizeServerTools(['openrouter:web_search', 'openrouter:web_search', 'nope', 'openrouter:datetime'])
  assert.deepEqual(next.default, ['openrouter:web_search', 'openrouter:datetime'])
  assert.deepEqual(next.parameters, {})
})

test('normalizeServerTools keeps valid parameters and drops malformed ones', () => {
  const next = normalizeServerTools({
    default: ['openrouter:web_search'],
    parameters: {
      'openrouter:web_search': { engine: 'parallel', max_uses: 3, allowed_domains: ['a.com'] },
      'openrouter:datetime': { timezone: 'Asia/Kolkata' },
      'openrouter:web_fetch': 'not-an-object',
      'bad:id': { x: 1 },
    },
  })
  assert.deepEqual(next.parameters['openrouter:web_search'], {
    engine: 'parallel',
    max_uses: 3,
    allowed_domains: ['a.com'],
  })
  assert.deepEqual(next.parameters['openrouter:datetime'], { timezone: 'Asia/Kolkata' })
  assert.equal('openrouter:web_fetch' in next.parameters, false)
  assert.equal('bad:id' in next.parameters, false)
})

test('normalizeToolParameters drops prototype-polluting keys and empty objects', () => {
  const parsed = JSON.parse('{"__proto__":{"polluted":true},"engine":"parallel","constructor":"x"}')
  const clean = normalizeToolParameters(parsed)
  assert.deepEqual(clean, { engine: 'parallel' })
  assert.equal({}.polluted, undefined)
  assert.equal(normalizeToolParameters({}), null)
  assert.equal(normalizeToolParameters(null), null)
})

test('parseToolsCatalog keeps active tools and normalises fields', () => {
  const parsed = parseToolsCatalog(catalog)
  assert.equal(parsed.total, 2)
  assert.deepEqual(parsed.tools.map((tool) => tool.id), ['openrouter:web_search', 'openrouter:datetime'])
  const search = parsed.tools[0]
  assert.equal(search.name, 'Web search')
  assert.deepEqual(search.supportedApiFormats, ['chat-completions', 'responses', 'anthropic-messages'])
  assert.equal(search.defaultEngine, 'native')
  assert.equal(search.fallbackEngine, 'exa')
  assert.deepEqual(search.engines, [{ id: 'parallel', executedBy: 'openrouter', dataRegions: ['global'] }])
  assert.equal(search.parametersSchema.properties.engine.enum[1], 'parallel')
})

test('parseToolsCatalog rejects a body that is not a catalog', () => {
  assert.throws(() => parseToolsCatalog({ data: 'nope' }), /server-tools catalog/)
  assert.throws(() => parseToolsCatalog('not json'), /did not answer with JSON/)
})

test('toolEntries expands ids with a fresh copy of the parameters', () => {
  const parameters = { 'openrouter:web_search': { engine: 'parallel', max_uses: 3 } }
  const entries = toolEntries(['openrouter:web_search', 'openrouter:datetime', 'bad'], parameters)
  assert.deepEqual(entries, [
    { type: 'openrouter:web_search', parameters: { engine: 'parallel', max_uses: 3 } },
    { type: 'openrouter:datetime' },
  ])
  entries[0].parameters.max_uses = 9
  assert.equal(parameters['openrouter:web_search'].max_uses, 3)
})

test('mergeServerTools appends, replaces by type, and preserves client tools', () => {
  const clientTools = [
    { type: 'function', function: { name: 'read_file' } },
    { type: 'openrouter:web_search', parameters: { engine: 'exa' } },
  ]
  const entries = [
    { type: 'openrouter:web_search', parameters: { engine: 'parallel', max_uses: 3 } },
    { type: 'openrouter:datetime' },
  ]
  const merged = mergeServerTools(clientTools, entries)
  assert.equal(merged.changed, true)
  assert.equal(merged.tools.length, 3)
  assert.deepEqual(merged.tools[0], clientTools[0])
  assert.deepEqual(merged.tools[1], { type: 'openrouter:web_search', parameters: { engine: 'parallel', max_uses: 3 } })
  assert.deepEqual(merged.tools[2], { type: 'openrouter:datetime' })
})

test('mergeServerTools is a no-op when the entries are already in the body', () => {
  const body = { tools: [{ type: 'openrouter:datetime' }] }
  assert.equal(applyServerTools(body, [{ type: 'openrouter:datetime' }]), false)
  assert.deepEqual(body.tools, [{ type: 'openrouter:datetime' }])
})

test('mergeServerTools leaves a non-array tools value alone', () => {
  const merged = mergeServerTools('weird', [{ type: 'openrouter:datetime' }])
  assert.equal(merged.changed, false)
  assert.equal(merged.tools, 'weird')
})

test('applyServerTools creates the tools array when the body has none', () => {
  const body = { model: 'x' }
  assert.equal(applyServerTools(body, [{ type: 'openrouter:web_search' }]), true)
  assert.deepEqual(body.tools, [{ type: 'openrouter:web_search' }])
})

test('apiFormatOf and toolSupportsApi map provider api names', () => {
  assert.equal(apiFormatOf('openai-completions'), 'chat-completions')
  assert.equal(apiFormatOf('openai-responses'), 'responses')
  assert.equal(apiFormatOf('anthropic-messages'), 'anthropic-messages')
  assert.equal(apiFormatOf('something-else'), null)
  const tool = { supportedApiFormats: ['chat-completions'] }
  assert.equal(toolSupportsApi(tool, 'openai-completions'), true)
  assert.equal(toolSupportsApi(tool, 'openai-responses'), false)
  assert.equal(toolSupportsApi(tool, 'something-else'), true)
  assert.equal(toolSupportsApi({}, 'openai-responses'), true)
})

test('fetchToolsCatalog sends the caller key and parses the answer', async () => {
  let seen
  const fetchStub = async (url, init) => {
    seen = { url, init }
    return { ok: true, status: 200, text: async () => JSON.stringify(catalog) }
  }
  const result = await fetchToolsCatalog('https://openrouter.ai/api/v1/', {
    fetch: fetchStub,
    authorization: 'Bearer sk-test',
  })
  assert.equal(seen.url, 'https://openrouter.ai/api/v1/tools')
  assert.equal(seen.init.headers.authorization, 'Bearer sk-test')
  assert.equal(result.tools.length, 2)
  assert.equal(typeof result.fetchedAt, 'number')
})

test('fetchToolsCatalog reports a non-2xx answer', async () => {
  const fetchStub = async () => ({ ok: false, status: 401, text: async () => '{}' })
  await assert.rejects(
    () => fetchToolsCatalog('https://openrouter.ai/api/v1', { fetch: fetchStub }),
    /answered 401/,
  )
})

test('isServerToolId accepts the catalog ids and rejects paths', () => {
  assert.equal(isServerToolId('openrouter:web_search'), true)
  assert.equal(isServerToolId('openrouter:experimental__search_models'), true)
  assert.equal(isServerToolId('openrouter:../etc'), false)
  assert.equal(isServerToolId('web_search'), false)
})
