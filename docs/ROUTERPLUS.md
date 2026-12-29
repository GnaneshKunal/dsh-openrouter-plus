# RouterPlus provider support

RouterPlus is a second provider kind beside OpenRouter. One relay serves both: each upstream
target carries a `provider` value, and the relay selects the adapter from that value.

## Provider selection

The provider is stored per target. Domain detection only fills the default when a target is
created or registered:

- `openrouter.ai` and its subdomains default to `openrouter`.
- `routerplus.com` and its subdomains, including `api-in.routerplus.com`, default to `routerplus`.
- An unknown host defaults to `openrouter` for compatibility. Set `provider: routerplus` explicitly
  for a custom proxy.

Existing targets without a `provider` field detect the provider from their upstream hostname.
An unknown host falls back to `openrouter`. The legacy global `upstream` also has a `provider`
field, defaulting to `openrouter` or detected from its hostname.

```yaml
targets:
  rp-9f3a:
    upstream: https://api.routerplus.com/v1
    provider: routerplus
    tier: null
```

RouterPlus targets ignore `tier`; OpenRouter's service-tier mounts do not apply to them.

## Routing presets and controls

OpenRouter's `service_tier`, throughput sort, `:floor` variants and precision floor do not exist
on RouterPlus. The RouterPlus adapter offers its own controls instead:

| Preset | Request change |
| --- | --- |
| `auto` | Sends no routing controls. RouterPlus routing policies apply. |
| `cheapest` | `provider.sort: "price"`. Overrides a saved policy order. |
| `nofallback` | `provider.allow_fallbacks: false`. Keeps the first route only. |
| `strict` | `provider.require_parameters: true`. Refuses a route that would drop a field. |

A Session can also set a provider pin and a price cap. A pin writes
`provider.only: [<provider id>]` with `provider.allow_fallbacks: false`. It removes conflicting
`sort`, `max_price`, `order` and `ignore` fields. The price cap writes
`provider.max_price: { prompt?, completion? }` in USD per million tokens.

Provider ids come from `providers[].id` in RouterPlus's public catalog, for example `anthropic`
or `openrouter`.

## Live model sync

RouterPlus's authenticated `GET /v1/models` lists what the key can call. It carries no context
windows or prices. The adapter merges it with the public
`https://app.routerplus.com/api/models.json` catalog and:

- filters to chat models (an output modality list must include `text`)
- skips `rp-` aliases that carry `canonical_slug`
- accepts ids with or without `/`
- fills `contextWindow` and `maxTokens` from the public catalog
- keeps route entries limited to fields DSH accepts

The authenticated model listing uses the provider row's credential, or the last key relayed to
that upstream. A key is never reused across different upstreams.

## Server tools

RouterPlus's seven server tools are available per Session and per profile:

`tako:search`, `parallel:search`, `parallel:extract`, `parallel:image_search`,
`parallel:place_search`, `parallel:decisions` and `parallel:research`.

The catalog comes from `https://app.routerplus.com/api/tools.json`. Parameter schemas and limits
are built into the adapter because the public feed has no schema. The relay merges selected
tools into `tools[]`; RouterPlus runs them for the model. Server tools require an organization
key and catalog models. A request that uses them can run for up to 150 seconds and returns the
finished answer after the tool turns finish.

The Host adds `x-session-id` to relay-bound inference requests when the provider adapter does not
send one. This is required because pi-ai detects only OpenRouter routes, not a RouterPlus row
pointed at the loopback relay. Without the header the relay cannot resolve the Session's server
tools or routing preset.

RouterPlus server tools are provider-side tools. The model calls them directly by their
provider-normalized names (`parallel_search`, `parallel_extract`, and so on), not through the
`run_code` SDK. The Host injects a note with the selected names, and the model must prefer them
over Parallel MCP while they are selected.

OpenRouter and RouterPlus tool settings are stored separately: `serverTools` for OpenRouter and
`routerplus.serverTools` for RouterPlus. Session choices are namespaced by provider.

## Spend, limits and audit

Every billed response carries `usage.cost`, so the relay's cost telemetry works for both
providers. RouterPlus responses also carry:

- `x-request-id` for `GET /v1/generation?id=<id>`
- `x-tm-provider`, `x-tm-served-by`, `x-tm-upstream-model`, `x-tm-attempts`
- `x-tm-dropped-params`, `x-tm-route-role`, `x-tm-dedicated-endpoint`, `x-tm-auto-cache`
- `x-tm-remaining-rpm`, `x-tm-remaining-tpm`, `x-tm-error-code`, `x-tm-error-origin`
- `x-tm-server-tools`

The relay records these fields on each request. When a response has no cost or provider, or
reports more than one attempt, the relay reads `GET /v1/generation?id=<request-id>` and fills
only missing fields. That also covers Anthropic-surface streams that fail after the answer
starts.

The control API exposes `GET /__openrouter-plus/routerplus/usage?route=<route>&model=<model>`
for balance, recent attempts and effective limits. It uses the route's key and caches the
answer for ten seconds. The key is never stored or returned.

`usage.cost` is `0` for BYOK calls and for requests paid from a RouterPlus Pass allowance. The
generation audit distinguishes those from a genuinely free call through `billing_source` and
`inference_cost_usd`.

## Control endpoints

- `GET/POST /__openrouter-plus/routerplus/routing`: Session preset, pin and price cap.
- `POST /__openrouter-plus/routerplus/routing/default`: profile defaults under
  `routerplus.defaultPreset` and `routerplus.maxPrice`.
- `GET /__openrouter-plus/routerplus/usage`: balance, recent attempts and limits.
- `GET /__openrouter-plus/providers?provider=routerplus&model=<id>`: provider rows for the picker.
- `GET/POST /__openrouter-plus/server-tools` and `/server-tools/config` accept `provider`.

All per-Session RouterPlus choices are memory-only, like the OpenRouter choices. Profile
defaults are written through the normal config editor.

## OpenRouter-only features

These stay OpenRouter-only and are not sent to RouterPlus targets:

- `service_tier` presets (`flex`, `priority`, `ultrafast`, `standard`, `auto`)
- throughput sorting, `provider.quantizations` precision floors
- `:floor`, `:nitro` and `:free` model variants
- `@preset/<slug>` model names
- OpenRouter endpoint listings and `X-Generation-Id` / `X-Provider-Name` headers

## Privacy and keys

The relay still holds no API key and binds only to loopback. It forwards the caller's
`Authorization` header verbatim. Model sync and balance reads reuse a key only for the upstream
it was sent to. RouterPlus hashes end-user identifiers before forwarding them.

## Current limits

- The `/openrouter-plus` terminal command's `preset`, `precision` and `provider` verbs remain
  OpenRouter-specific. RouterPlus Session routing is available from the Web UI and the
  `/routerplus/routing` control routes.
- Balance, recent attempts and limits are exposed by the control API, not yet by a settings card.
- The provider listing does not show speed, uptime or precision because RouterPlus's public
  catalog does not publish them.
- RouterPlus sends some headers as HTTP trailers on streamed server-tool responses. The Fetch
  API does not expose trailers, so `x-tm-dropped-params` from a streamed tool answer can be
  missing. Provider and token fields are recovered from the generation audit, and the tool count
  comes from `usage.server_tool_use` in the response body.
