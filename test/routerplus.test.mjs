import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PROVIDER_IDS,
  PROVIDER_OPENROUTER,
  PROVIDER_ROUTERPLUS,
  ROUTERPLUS_MAX_PRICE_LIMIT,
  ROUTERPLUS_PRESET_IDS,
  ROUTERPLUS_PRESET_WIRE,
  ROUTERPLUS_PUBLIC_MODELS_URL,
  ROUTERPLUS_PUBLIC_ORIGIN,
  applyRouterPlusRecipe,
  buildRouterPlusRecipe,
  detectProvider,
  fetchRouterPlusCatalog,
  mergeRouterPlusModels,
  normalizeMaxPrice,
  normalizeProvider,
  normalizeRouterPlusPreset,
  parseRouterPlusCatalog,
  providerOfTarget,
  routerPlusProviderGroups,
  routerPlusProviderRows,
} from '../lib/routerplus.js'

/** One public RouterPlus catalog model, trimmed to the fields this module reads. */
function publicModel(id, overrides = {}) {
  return {
    id,
    display_name: overrides.display_name ?? id,
    context_length: overrides.context_length === undefined ? 200000 : overrides.context_length,
    max_output_tokens: overrides.max_output_tokens === undefined ? 64000 : overrides.max_output_tokens,
    output_modalities: overrides.output_modalities ?? ['text'],
    ...(overrides.input_modalities === undefined ? {} : { input_modalities: overrides.input_modalities }),
    providers: overrides.providers ?? [
      {
        id: 'p1',
        name: 'Provider One',
        dialect: 'openai',
        prompt_logging: 'none',
        upstream_id: 'vendor/upstream-id',
        pricing_usd_per_million: { prompt: '0.3', cached_prompt: '0.006', completion: '1.2' },
      },
    ],
    served_by: overrides.served_by ?? [
      { id: 'p1', name: 'Provider One', zdr: true, routes: [{ via: 'p1', direct: true }] },
    ],
  }
}

/** One auth listing row (OpenAI shape). */
function authModel(id, overrides = {}) {
  return {
    id,
    object: 'model',
    created: 1756900000,
    owned_by: 'vendor',
    architecture: {
      input_modalities: overrides.input_modalities ?? ['text', 'image', 'file'],
      output_modalities: overrides.output_modalities ?? ['text'],
    },
    ...(overrides.canonical_slug === undefined ? {} : { canonical_slug: overrides.canonical_slug }),
  }
}

// ---------------------------------------------------------------------------
// constants
// ---------------------------------------------------------------------------

test('the provider and preset constants have their documented values', () => {
  assert.equal(PROVIDER_OPENROUTER, 'openrouter')
  assert.equal(PROVIDER_ROUTERPLUS, 'routerplus')
  assert.deepEqual(PROVIDER_IDS, ['openrouter', 'routerplus'])
  assert.equal(ROUTERPLUS_PUBLIC_ORIGIN, 'https://app.routerplus.com')
  assert.equal(ROUTERPLUS_PUBLIC_MODELS_URL, 'https://app.routerplus.com/api/models.json')
  assert.deepEqual(ROUTERPLUS_PRESET_IDS, ['auto', 'cheapest', 'nofallback', 'strict'])
  assert.equal(ROUTERPLUS_MAX_PRICE_LIMIT, 1_000_000)
  assert.deepEqual(ROUTERPLUS_PRESET_WIRE, {
    auto: {},
    cheapest: { sort: 'price' },
    nofallback: { allowFallbacks: false },
    strict: { requireParameters: true },
  })
  assert.equal(Object.isFrozen(ROUTERPLUS_PRESET_WIRE), true)
  assert.equal(Object.isFrozen(ROUTERPLUS_PRESET_WIRE.cheapest), true)
})

// ---------------------------------------------------------------------------
// provider detection
// ---------------------------------------------------------------------------

test('detectProvider() matches OpenRouter and RouterPlus hosts and their subdomains', () => {
  assert.equal(detectProvider('https://openrouter.ai/api/v1'), 'openrouter')
  assert.equal(detectProvider('https://api.openrouter.ai/api/v1'), 'openrouter')
  assert.equal(detectProvider('https://routerplus.com/v1'), 'routerplus')
  assert.equal(detectProvider('https://api.routerplus.com/v1'), 'routerplus')
  assert.equal(detectProvider('https://api-in.routerplus.com/v1'), 'routerplus')
  assert.equal(detectProvider('https://API.ROUTERPLUS.COM:8443/v1'), 'routerplus')
})

test('detectProvider() rejects custom hosts, suffix tricks and invalid URLs', () => {
  assert.equal(detectProvider('https://example.com/v1'), null)
  assert.equal(detectProvider('https://routerplus.com.evil.example/v1'), null)
  assert.equal(detectProvider('https://notrouterplus.com/v1'), null)
  assert.equal(detectProvider('https://openrouter.ai.evil.example/v1'), null)
  assert.equal(detectProvider('https://notopenrouter.ai/v1'), null)
  assert.equal(detectProvider('not a url'), null)
  assert.equal(detectProvider(''), null)
  assert.equal(detectProvider(null), null)
  assert.equal(detectProvider(undefined), null)
})

test('normalizeProvider() trims, lowercases and falls back', () => {
  assert.equal(normalizeProvider(' ROUTERPLUS '), 'routerplus')
  assert.equal(normalizeProvider('OpenRouter'), 'openrouter')
  assert.equal(normalizeProvider('unknown'), 'openrouter')
  assert.equal(normalizeProvider(null), 'openrouter')
  assert.equal(normalizeProvider(42, 'routerplus'), 'routerplus')
  assert.equal(normalizeProvider('nope', 'routerplus'), 'routerplus')
})

test('providerOfTarget() prefers an explicit provider, then the upstream host, then the fallback', () => {
  assert.equal(providerOfTarget({ provider: 'routerplus', upstream: 'https://openrouter.ai/api/v1' }), 'routerplus')
  assert.equal(providerOfTarget({ provider: 'openrouter', upstream: 'https://api.routerplus.com/v1' }), 'openrouter')
  assert.equal(providerOfTarget({ provider: 'bogus', upstream: 'https://api.routerplus.com/v1' }), 'routerplus')
  assert.equal(providerOfTarget({ upstream: 'https://api.routerplus.com/v1' }), 'routerplus', 'a legacy target detects RouterPlus')
  assert.equal(providerOfTarget({ upstream: 'https://openrouter.ai/api/v1' }), 'openrouter')
  assert.equal(providerOfTarget({ upstream: 'https://example.com/v1' }), 'openrouter')
  assert.equal(providerOfTarget({ upstream: 'https://example.com/v1' }, 'routerplus'), 'routerplus')
  assert.equal(providerOfTarget(null), 'openrouter')
  assert.equal(providerOfTarget(undefined, 'routerplus'), 'routerplus')
})

// ---------------------------------------------------------------------------
// presets, max price and recipes
// ---------------------------------------------------------------------------

test('normalizeRouterPlusPreset() accepts known ids case-insensitively and falls back', () => {
  assert.equal(normalizeRouterPlusPreset(' CHEAPEST '), 'cheapest')
  assert.equal(normalizeRouterPlusPreset('NoFallback'), 'nofallback')
  assert.equal(normalizeRouterPlusPreset('strict'), 'strict')
  assert.equal(normalizeRouterPlusPreset('auto'), 'auto')
  assert.equal(normalizeRouterPlusPreset('unknown'), 'auto')
  assert.equal(normalizeRouterPlusPreset(null), 'auto')
  assert.equal(normalizeRouterPlusPreset('unknown', 'strict'), 'strict')
})

test('normalizeMaxPrice() accepts finite numbers in range and returns a fresh object', () => {
  assert.deepEqual(normalizeMaxPrice({ prompt: 1 }), { prompt: 1 })
  assert.deepEqual(normalizeMaxPrice({ completion: 2.5 }), { completion: 2.5 })
  assert.deepEqual(normalizeMaxPrice({ prompt: 0, completion: 1_000_000 }), { prompt: 0, completion: 1_000_000 })
  const input = { prompt: 3, completion: 4 }
  const output = normalizeMaxPrice(input)
  assert.deepEqual(output, { prompt: 3, completion: 4 })
  assert.notEqual(output, input)
  assert.deepEqual(normalizeMaxPrice({ prompt: 3, extra: 'ignored' }), { prompt: 3 })
})

test('normalizeMaxPrice() rejects missing, invalid, array and unknown-only values', () => {
  assert.equal(normalizeMaxPrice(null), null)
  assert.equal(normalizeMaxPrice(undefined), null)
  assert.equal(normalizeMaxPrice([]), null)
  assert.equal(normalizeMaxPrice([1, 2]), null)
  assert.equal(normalizeMaxPrice({}), null)
  assert.equal(normalizeMaxPrice({ other: 1 }), null)
  assert.equal(normalizeMaxPrice({ prompt: -1 }), null)
  assert.equal(normalizeMaxPrice({ prompt: 1_000_001 }), null)
  assert.equal(normalizeMaxPrice({ prompt: Number.NaN }), null)
  assert.equal(normalizeMaxPrice({ prompt: Number.POSITIVE_INFINITY }), null)
  assert.equal(normalizeMaxPrice({ prompt: '1' }), null, 'numeric strings are rejected for API writes')
  assert.equal(normalizeMaxPrice({ prompt: 1, completion: '2' }), null, 'one invalid field rejects the whole cap')
  assert.equal(normalizeMaxPrice({ prompt: 1, completion: null }), null)
  assert.equal(normalizeMaxPrice({ prompt: null, completion: 1 }), null)
})

test('buildRouterPlusRecipe() carries the preset wire controls and defaults', () => {
  assert.deepEqual(buildRouterPlusRecipe({ preset: 'auto' }), {
    provider: 'routerplus',
    preset: 'auto',
    sort: null,
    allowFallbacks: null,
    requireParameters: null,
    maxPrice: null,
    pin: null,
    pinChosen: null,
    serviceTier: null,
    variant: null,
    precision: null,
    quantizations: null,
    tools: [],
  })
  assert.equal(buildRouterPlusRecipe({ preset: 'cheapest' }).sort, 'price')
  assert.equal(buildRouterPlusRecipe({ preset: 'nofallback' }).allowFallbacks, false)
  assert.equal(buildRouterPlusRecipe({ preset: 'strict' }).requireParameters, true)
  assert.equal(buildRouterPlusRecipe({ preset: 'bogus' }).preset, 'auto')
  assert.equal(buildRouterPlusRecipe().preset, 'auto')
})

test('buildRouterPlusRecipe() keeps preset fields beside a pin and normalizes the cap', () => {
  const recipe = buildRouterPlusRecipe({ preset: 'strict', pin: '  p1  ', maxPrice: { prompt: 2 } })
  assert.equal(recipe.pin, 'p1')
  assert.equal(recipe.pinChosen, 'p1')
  assert.equal(recipe.requireParameters, true)
  assert.equal(recipe.sort, null)
  assert.equal(recipe.allowFallbacks, null)
  assert.deepEqual(recipe.maxPrice, { prompt: 2 })
  assert.equal(buildRouterPlusRecipe({ pin: '   ' }).pin, null)
  assert.equal(buildRouterPlusRecipe({ pin: 7 }).pin, null)
})

// ---------------------------------------------------------------------------
// applying a recipe
// ---------------------------------------------------------------------------

test('applyRouterPlusRecipe() ignores a null recipe or a non-RouterPlus provider', () => {
  const body = { model: 'x', provider: { sort: 'price' } }
  assert.equal(applyRouterPlusRecipe(body, null), false)
  assert.equal(applyRouterPlusRecipe(body, { provider: 'openrouter', sort: 'price' }), false)
  assert.equal(applyRouterPlusRecipe(body, { provider: 'routerplus' }), false)
  assert.deepEqual(body, { model: 'x', provider: { sort: 'price' } })
})

test('applyRouterPlusRecipe() treats auto as a no-op and never creates an empty provider', () => {
  const bare = { model: 'x' }
  assert.equal(applyRouterPlusRecipe(bare, buildRouterPlusRecipe({ preset: 'auto' })), false)
  assert.equal('provider' in bare, false)
  const caller = { model: 'x', provider: { only: ['p1'], allow_fallbacks: false, custom: true } }
  assert.equal(applyRouterPlusRecipe(caller, buildRouterPlusRecipe({ preset: 'auto' })), false)
  assert.deepEqual(caller.provider, { only: ['p1'], allow_fallbacks: false, custom: true })
})

test('applyRouterPlusRecipe() writes cheapest, nofallback and strict controls idempotently', () => {
  const body = { model: 'x', provider: { custom: 'keep' } }
  const cheapest = buildRouterPlusRecipe({ preset: 'cheapest' })
  assert.equal(applyRouterPlusRecipe(body, cheapest), true)
  assert.deepEqual(body.provider, { custom: 'keep', sort: 'price' })
  assert.equal(applyRouterPlusRecipe(body, cheapest), false, 'idempotent')

  assert.equal(applyRouterPlusRecipe(body, buildRouterPlusRecipe({ preset: 'nofallback' })), true)
  assert.equal(body.provider.allow_fallbacks, false)
  assert.equal(applyRouterPlusRecipe(body, buildRouterPlusRecipe({ preset: 'nofallback' })), false)

  assert.equal(applyRouterPlusRecipe(body, buildRouterPlusRecipe({ preset: 'strict' })), true)
  assert.equal(body.provider.require_parameters, true)
  assert.equal(applyRouterPlusRecipe(body, buildRouterPlusRecipe({ preset: 'strict' })), false)
  assert.equal(body.provider.sort, 'price', 'fields a later recipe did not set stay')
  assert.equal(body.provider.custom, 'keep')
})

test('applyRouterPlusRecipe() writes and replaces max_price, order and ignore', () => {
  const body = { model: 'x' }
  const recipe = buildRouterPlusRecipe({ preset: 'auto', maxPrice: { prompt: 1, completion: 2 } })
  assert.equal(applyRouterPlusRecipe(body, recipe), true)
  assert.deepEqual(body.provider, { max_price: { prompt: 1, completion: 2 } })
  assert.equal(applyRouterPlusRecipe(body, recipe), false, 'idempotent')
  assert.equal(applyRouterPlusRecipe(body, buildRouterPlusRecipe({ preset: 'auto', maxPrice: { prompt: 3 } })), true)
  assert.deepEqual(body.provider.max_price, { prompt: 3 })

  const lists = { provider: 'routerplus', order: [' p1 ', 'p2'], ignore: ['p3'] }
  assert.equal(applyRouterPlusRecipe(body, lists), true)
  assert.deepEqual(body.provider.order, ['p1', 'p2'])
  assert.deepEqual(body.provider.ignore, ['p3'])
  assert.equal(applyRouterPlusRecipe(body, lists), false, 'idempotent')
  assert.notEqual(body.provider.order, lists.order, 'the caller list is copied')
})

test('applyRouterPlusRecipe() ignores malformed order and ignore lists', () => {
  const body = { model: 'x' }
  assert.equal(applyRouterPlusRecipe(body, { provider: 'routerplus', order: ['a', ''], ignore: 'p1' }), false)
  assert.equal('provider' in body, false)
  assert.equal(applyRouterPlusRecipe(body, { provider: 'routerplus', order: ['a', 2] }), false)
  const caller = { provider: { order: ['kept'] } }
  assert.equal(applyRouterPlusRecipe(caller, { provider: 'routerplus', order: ['bad', ''] }), false)
  assert.deepEqual(caller.provider, { order: ['kept'] })
})

test('applyRouterPlusRecipe() gives a pin precedence over sort, max_price, order and ignore', () => {
  const body = {
    model: 'x',
    provider: {
      sort: 'price',
      max_price: { prompt: 9 },
      order: ['p1'],
      ignore: ['p2'],
      require_parameters: true,
      data_collection: 'deny',
    },
  }
  const recipe = {
    ...buildRouterPlusRecipe({ preset: 'strict', pin: ' p1 ', maxPrice: { prompt: 1 } }),
    order: ['p2'],
    ignore: ['p3'],
  }
  assert.equal(applyRouterPlusRecipe(body, recipe), true)
  assert.deepEqual(body.provider, {
    require_parameters: true,
    data_collection: 'deny',
    only: ['p1'],
    allow_fallbacks: false,
  })
  assert.equal(applyRouterPlusRecipe(body, recipe), false, 'idempotent')
})

test('applyRouterPlusRecipe() leaves require_parameters alone when a pin recipe is not strict', () => {
  const withTrue = { provider: { require_parameters: true, only: ['p1'], allow_fallbacks: false } }
  const plainPin = buildRouterPlusRecipe({ preset: 'nofallback', pin: 'p1' })
  assert.equal(applyRouterPlusRecipe(withTrue, plainPin), false)
  assert.equal(withTrue.provider.require_parameters, true)

  const withFalse = { provider: { require_parameters: false } }
  assert.equal(applyRouterPlusRecipe(withFalse, plainPin), true)
  assert.equal(withFalse.provider.require_parameters, false)
  assert.deepEqual(withFalse.provider.only, ['p1'])
  assert.equal(withFalse.provider.allow_fallbacks, false)

  const bare = { model: 'x' }
  assert.equal(applyRouterPlusRecipe(bare, plainPin), true)
  assert.equal('require_parameters' in bare.provider, false)
})

test('applyRouterPlusRecipe() creates the provider block a pin needs', () => {
  const body = { model: 'x' }
  assert.equal(applyRouterPlusRecipe(body, buildRouterPlusRecipe({ preset: 'auto', pin: 'p1' })), true)
  assert.deepEqual(body.provider, { only: ['p1'], allow_fallbacks: false })
})

// ---------------------------------------------------------------------------
// parsing the public catalog
// ---------------------------------------------------------------------------

test('parseRouterPlusCatalog() normalizes a public model and keeps raw prices', () => {
  const parsed = parseRouterPlusCatalog({ models: [publicModel('vendor/model')] })
  assert.equal(parsed.total, 1)
  assert.deepEqual(parsed.models[0], {
    id: 'vendor/model',
    displayName: 'vendor/model',
    contextLength: 200000,
    maxOutputTokens: 64000,
    pricing: null,
    providers: [{
      id: 'p1',
      name: 'Provider One',
      dialect: 'openai',
      promptLogging: 'none',
      pricing: { prompt: '0.3', cached_prompt: '0.006', completion: '1.2' },
      upstreamId: 'vendor/upstream-id',
      enabled: null,
    }],
    servedBy: [{
      id: 'p1',
      name: 'Provider One',
      zdr: true,
      routes: [{ via: 'p1', direct: true }],
    }],
    outputModalities: ['text'],
    inputModalities: null,
  })
})

test('parseRouterPlusCatalog() keeps null for every missing field', () => {
  const parsed = parseRouterPlusCatalog({ models: [{ id: 'bare' }] })
  assert.deepEqual(parsed.models[0], {
    id: 'bare',
    displayName: null,
    contextLength: null,
    maxOutputTokens: null,
    pricing: null,
    providers: null,
    servedBy: null,
    outputModalities: null,
    inputModalities: null,
  })
})

test('parseRouterPlusCatalog() skips entries without a usable id', () => {
  const parsed = parseRouterPlusCatalog({
    models: [
      null,
      7,
      'nope',
      {},
      { id: '' },
      { id: '   ' },
      { id: 42 },
      publicModel('good/one'),
    ],
  })
  assert.deepEqual(parsed.models.map((model) => model.id), ['good/one'])
  assert.equal(parsed.total, 1)
})

test('parseRouterPlusCatalog() reads model pricing, modalities, enabled and missing provider fields', () => {
  const parsed = parseRouterPlusCatalog({
    models: [{
      id: 'vendor/model',
      display_name: ' Display ',
      context_length: 1000,
      max_output_tokens: null,
      pricing_usd_per_million: { prompt: '1', completion: '2' },
      input_modalities: ['text', 'image'],
      output_modalities: ['text'],
      providers: [
        { id: 'p1', enabled: false, pricing_usd_per_million: { prompt: '1' } },
        { id: 'p2', name: 'Two', dialect: 'anthropic', prompt_logging: 'retained', pricing_usd_per_million: { completion: '5' } },
        null,
        { name: 'No Id' },
      ],
      served_by: [
        { id: 'p2', name: 'Two', zdr: false, routes: [{ via: 'p2', direct: false }, 'junk'] },
        null,
      ],
    }],
  })
  const model = parsed.models[0]
  assert.equal(model.displayName, 'Display')
  assert.equal(model.maxOutputTokens, null)
  assert.deepEqual(model.pricing, { prompt: '1', completion: '2' })
  assert.deepEqual(model.inputModalities, ['text', 'image'])
  assert.equal(model.providers.length, 2)
  assert.equal(model.providers[0].enabled, false)
  assert.equal(model.providers[0].name, null)
  assert.equal(model.providers[1].enabled, null)
  assert.equal(model.providers[1].promptLogging, 'retained')
  assert.deepEqual(model.servedBy, [{
    id: 'p2',
    name: 'Two',
    zdr: false,
    routes: [{ via: 'p2', direct: false }],
  }])
})

test('parseRouterPlusCatalog() accepts a JSON string and a Buffer and enforces the byte cap', () => {
  const text = JSON.stringify({ models: [publicModel('a/b')] })
  assert.equal(parseRouterPlusCatalog(text).models.length, 1)
  assert.equal(parseRouterPlusCatalog(Buffer.from(text, 'utf8')).models.length, 1)
  assert.equal(parseRouterPlusCatalog(text, Buffer.byteLength(text, 'utf8')).models.length, 1)
  assert.throws(() => parseRouterPlusCatalog(text, 10), /larger than 10 bytes/)
  assert.throws(() => parseRouterPlusCatalog(Buffer.from(text, 'utf8'), 10), /larger than 10 bytes/)
})

test('parseRouterPlusCatalog() refuses invalid JSON and shapes without a models array', () => {
  assert.throws(() => parseRouterPlusCatalog('<html>'), /did not answer with JSON/)
  assert.throws(() => parseRouterPlusCatalog({}), /models/)
  assert.throws(() => parseRouterPlusCatalog({ models: 'nope' }), /models/)
  assert.throws(() => parseRouterPlusCatalog([]), /models/)
  assert.throws(() => parseRouterPlusCatalog(null), /models/)
  assert.throws(() => parseRouterPlusCatalog('{"error":"nope"}'), /models/)
})

// ---------------------------------------------------------------------------
// merging the auth listing with the public catalog
// ---------------------------------------------------------------------------

test('mergeRouterPlusModels() accepts both listing shapes and bare or slashed ids', () => {
  const publicCatalog = {
    models: parseRouterPlusCatalog({
      models: [publicModel('vendor/model'), publicModel('bare-id', { context_length: 128000, max_output_tokens: 16000 })],
    }).models,
  }
  const data = mergeRouterPlusModels({ data: [authModel('vendor/model'), authModel('bare-id')] }, publicCatalog)
  assert.deepEqual(data.models, [
    { id: 'vendor/model', contextWindow: 200000, maxTokens: 64000, input: ['image'] },
    { id: 'bare-id', contextWindow: 128000, maxTokens: 16000, input: ['image'] },
  ])
  assert.equal(data.skipped, 0)
  assert.equal(data.duplicates, 0)
  const models = mergeRouterPlusModels({ models: [authModel('vendor/model')] }, publicCatalog.models)
  assert.deepEqual(models.models, [data.models[0]])
  const noPublic = mergeRouterPlusModels({ data: [authModel('vendor/model')] }, null)
  assert.deepEqual(noPublic.models, [{ id: 'vendor/model', input: ['image'] }])
})

test('mergeRouterPlusModels() skips rp- alias rows and duplicate ids', () => {
  const result = mergeRouterPlusModels({
    data: [
      authModel('claude-sonnet-5'),
      authModel('rp-sonnet-5', { canonical_slug: 'claude-sonnet-5' }),
      authModel('claude-sonnet-5'),
      authModel('rp-empty', { canonical_slug: '' }),
      authModel('other-model', { canonical_slug: 'something-else' }),
      null,
      {},
    ],
  }, null)
  assert.deepEqual(result.models.map((model) => model.id), ['claude-sonnet-5', 'rp-empty', 'other-model'])
  assert.equal(result.skipped, 3, 'alias, empty canonical_slug is kept, invalid entries skipped')
  assert.equal(result.duplicates, 1)
})

test('mergeRouterPlusModels() skips non-chat models from the public catalog or the auth listing', () => {
  const publicCatalog = {
    models: [
      publicModel('chat/model'),
      publicModel('image/model', { output_modalities: ['image'] }),
      publicModel('decision/model', { output_modalities: ['decisions'] }),
    ],
  }
  const result = mergeRouterPlusModels({
    data: [
      authModel('chat/model'),
      authModel('image/model'),
      authModel('decision/model'),
      authModel('auth-image', { output_modalities: ['image'] }),
      authModel('auth-chat', { output_modalities: ['text'] }),
    ],
  }, publicCatalog)
  assert.deepEqual(result.models.map((model) => model.id), ['chat/model', 'auth-chat'])
  assert.equal(result.skipped, 3)
})

test('mergeRouterPlusModels() merges context, max tokens and input modalities with public precedence', () => {
  const publicCatalog = {
    models: [
      {
        id: 'vendor/model',
        contextLength: 500000,
        maxOutputTokens: 32000,
        inputModalities: ['text', 'image'],
        outputModalities: ['text'],
      },
    ],
  }
  const result = mergeRouterPlusModels({
    data: [{
      ...authModel('vendor/model'),
      context_length: 1000,
      max_output_tokens: 2000,
      top_provider: { context_length: 3000, max_completion_tokens: 4000 },
    }],
  }, publicCatalog)
  assert.deepEqual(result.models[0], {
    id: 'vendor/model',
    contextWindow: 500000,
    maxTokens: 32000,
    input: ['image'],
  })

  // When the public model has no numbers or modalities, the auth entry supplies them.
  const fallback = mergeRouterPlusModels({
    data: [{
      ...authModel('vendor/model', { input_modalities: ['text', 'image', 'audio'] }),
      context_length: 1000,
      max_output_tokens: 2000,
    }],
  }, [{ id: 'vendor/model', outputModalities: ['text'], contextLength: null, maxOutputTokens: null, inputModalities: null }])
  assert.deepEqual(fallback.models[0], {
    id: 'vendor/model',
    contextWindow: 1000,
    maxTokens: 2000,
    input: ['image'],
  })
})

test('mergeRouterPlusModels() rejects a malformed auth listing', () => {
  assert.throws(() => mergeRouterPlusModels(null, null), TypeError)
  assert.throws(() => mergeRouterPlusModels({}, null), TypeError)
  assert.throws(() => mergeRouterPlusModels({ data: 'nope' }, null), TypeError)
  assert.throws(() => mergeRouterPlusModels({ models: {} }, null), TypeError)
  assert.throws(() => mergeRouterPlusModels('[]', null), TypeError)
  assert.deepEqual(mergeRouterPlusModels({ data: [] }, null), { models: [], skipped: 0, duplicates: 0 })
})

// ---------------------------------------------------------------------------
// provider rows and groups
// ---------------------------------------------------------------------------

test('routerPlusProviderRows() maps public providers to picker rows with per-million prices', () => {
  const rows = routerPlusProviderRows(publicModel('vendor/model', {
    context_length: 200000,
    max_output_tokens: 64000,
    providers: [
      {
        id: 'p1',
        name: 'Provider One',
        dialect: 'openai',
        prompt_logging: 'none',
        upstream_id: 'u1',
        pricing_usd_per_million: { prompt: '0.3', cached_prompt: '0.006', completion: '1.2' },
      },
      {
        id: 'p2',
        name: 'Provider Two',
        dialect: 'anthropic',
        prompt_logging: 'retained',
        pricing_usd_per_million: { prompt: '0', completion: '0.5' },
      },
    ],
    served_by: [
      { id: 'p1', name: 'Provider One', zdr: true, routes: [{ via: 'p1', direct: true }] },
      { id: 'p2', name: 'Provider Two', zdr: false, routes: [{ via: 'p2', direct: true }] },
    ],
  }))
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0], {
    tag: 'p1',
    name: 'Provider One',
    tier: 'standard',
    precision: 'unknown',
    inputPrice: 0.3,
    outputPrice: 1.2,
    cacheReadPrice: 0.006,
    discount: 0,
    contextLength: 200000,
    maxCompletionTokens: 64000,
    uptime1d: null,
    uptime5m: null,
    uptime30m: null,
    latency: null,
    throughput: null,
    status: null,
    available: true,
    region: null,
    supportedParameters: [],
    promptLogging: 'none',
    dialect: 'openai',
    zdr: true,
  })
  assert.equal(rows[1].inputPrice, 0)
  assert.equal(rows[1].cacheReadPrice, null)
  assert.equal(rows[1].zdr, false)
  assert.equal(rows[1].promptLogging, 'retained')
  assert.equal(rows[1].dialect, 'anthropic')
})

test('routerPlusProviderRows() works on a parsed catalog model and matches zdr through routes', () => {
  const parsed = parseRouterPlusCatalog({
    models: [publicModel('vendor/model', {
      providers: [
        { id: 'p1', name: 'One', pricing_usd_per_million: { prompt: '1', completion: '2' } },
        { id: 'p2', name: 'Two', pricing_usd_per_million: { prompt: '3', completion: '4' } },
        { id: 'p3', name: 'Three', pricing_usd_per_million: { prompt: '5', completion: '6' } },
      ],
      served_by: [
        { id: 'p1', name: 'One', zdr: true, routes: [{ via: 'other', direct: true }, { via: 'p1', direct: false }] },
        { id: 'p2', name: 'Two', zdr: false, routes: [{ via: 'p2', direct: true }] },
      ],
    })],
  })
  const rows = routerPlusProviderRows(parsed.models[0])
  assert.deepEqual(rows.map((row) => row.tag), ['p1', 'p2', 'p3'])
  assert.deepEqual(rows.map((row) => row.zdr), [true, false, null])
  assert.equal(rows[0].contextLength, 200000)
  assert.equal(rows[0].maxCompletionTokens, 64000)
  assert.equal(rows[0].inputPrice, 1)
  assert.equal(rows[2].inputPrice, 5)
})

test('routerPlusProviderRows() omits disabled providers and handles missing data', () => {
  const rows = routerPlusProviderRows(publicModel('vendor/model', {
    providers: [
      { id: 'off', enabled: false, pricing_usd_per_million: { prompt: '1' } },
      { id: 'on', enabled: true, name: 'On', pricing_usd_per_million: { prompt: '2' } },
      { id: 'implicit', pricing_usd_per_million: { prompt: '3' } },
      { name: 'No id' },
      null,
    ],
    served_by: [],
  }))
  assert.deepEqual(rows.map((row) => row.tag), ['on', 'implicit'])
  assert.equal(rows[0].available, true)
  assert.equal(rows[1].name, 'implicit', 'a provider without a name falls back to its tag')
  assert.equal(rows[1].zdr, null)
  assert.deepEqual(routerPlusProviderRows({ id: 'x', enabled: false, providers: [{ id: 'p1' }] }), [])
  assert.deepEqual(routerPlusProviderRows(null), [])
  assert.deepEqual(routerPlusProviderRows({ id: 'x' }), [])
})

test('routerPlusProviderGroups() returns one standard group, or none', () => {
  const rows = routerPlusProviderRows(publicModel('vendor/model'))
  assert.deepEqual(routerPlusProviderGroups(rows), [{ id: 'standard', tags: ['p1'] }])
  assert.deepEqual(routerPlusProviderGroups([]), [])
  assert.deepEqual(routerPlusProviderGroups(null), [])
  assert.deepEqual(routerPlusProviderGroups([null, {}, { tag: ' ' }]), [])
})

// ---------------------------------------------------------------------------
// fetching the public catalog
// ---------------------------------------------------------------------------

test('fetchRouterPlusCatalog() reads the public URL with GET, manual redirect and a timeout signal', async () => {
  /** @type {Array<{ url: string, init: any }>} */
  const seen = []
  const payload = { models: [publicModel('vendor/model')] }
  const result = await fetchRouterPlusCatalog({
    fetch: async (url, init) => {
      seen.push({ url, init })
      return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
    },
  })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].url, 'https://app.routerplus.com/api/models.json')
  assert.equal(seen[0].init.method, 'GET')
  assert.equal(seen[0].init.redirect, 'manual')
  assert.equal(seen[0].init.headers.accept, 'application/json')
  assert.equal(typeof seen[0].init.signal?.aborted, 'boolean')
  assert.equal(result.url, 'https://app.routerplus.com/api/models.json')
  assert.equal(result.total, 1)
  assert.equal(result.models[0].id, 'vendor/model')
  assert.equal(typeof result.fetchedAt, 'number')
  assert.ok(result.fetchedAt > 0)
})

test('fetchRouterPlusCatalog() requires an injected fetch and reports HTTP, JSON, shape and cap errors', async () => {
  await assert.rejects(fetchRouterPlusCatalog({}), TypeError)
  await assert.rejects(fetchRouterPlusCatalog({ fetch: 'nope' }), TypeError)
  await assert.rejects(
    fetchRouterPlusCatalog({ fetch: async () => ({ ok: false, status: 502, text: async () => '' }) }),
    /answered 502/,
  )
  await assert.rejects(
    fetchRouterPlusCatalog({ fetch: async () => ({ ok: true, status: 200, text: async () => '<html>' }) }),
    /JSON/,
  )
  await assert.rejects(
    fetchRouterPlusCatalog({ fetch: async () => ({ ok: true, status: 200, text: async () => '{"error":"x"}' }) }),
    /models/,
  )
  const big = JSON.stringify({ models: [publicModel('vendor/model')] })
  await assert.rejects(
    fetchRouterPlusCatalog({ fetch: async () => ({ ok: true, status: 200, text: async () => big }), maxBytes: 10 }),
    /larger than 10 bytes/,
  )
})

test('fetchRouterPlusCatalog() times out a fetch that never answers, and aborts it', async () => {
  let aborted = false
  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      aborted = true
      reject(new Error('aborted'))
    })
  })
  await assert.rejects(fetchRouterPlusCatalog({ fetch: fetchImpl, timeoutMs: 20 }), /timed out after 20 ms/)
  assert.equal(aborted, true)

  // A stub that ignores the signal still cannot hold the read open.
  await assert.rejects(
    fetchRouterPlusCatalog({ fetch: () => new Promise(() => {}), timeoutMs: 10 }),
    /timed out after 10 ms/,
  )
  // Nor can a body that never finishes.
  await assert.rejects(
    fetchRouterPlusCatalog({
      fetch: async () => ({ ok: true, status: 200, text: () => new Promise(() => {}) }),
      timeoutMs: 10,
    }),
    /timed out after 10 ms/,
  )
})

test('fetchRouterPlusCatalog() propagates a network error', async () => {
  await assert.rejects(
    fetchRouterPlusCatalog({ fetch: async () => { throw new Error('offline') } }),
    /offline/,
  )
})
