# dsh-openrouter-plus — architecture & module contract

A DeepSeek Harness plugin that adds **OpenRouter service-tier routing** without patching any
shipped package: it runs a loopback relay that applies a routing *preset* to OpenAI-compatible
request bodies, exposes a live status API, and adds an **OpenRouter Plus settings page** that can
create a real provider route in the profile pointing at the relay.

Background: `deepseek-harness` discussion #9787 asks for a `serviceTier` field on
`@deepseek-ai/dsh-llm-pi-ai` provider profiles. That field lives in a package a third-party
plugin cannot patch. The relay achieves the same wire effect entirely through configuration, so it
survives `bun install -g` upgrades.

A preset is more than one field. `service_tier`, `provider.sort` and the `:floor` / `:nitro` model
suffixes are three levers with three contracts, and only certain combinations are defined — which is
why the plugin exposes outcomes (`Fastest · standard price`, `Flex`, `Floor`) and keeps the wire
recipe in one table (`PRESET_WIRE`) rather than offering the raw fields.

```
composer/model picker
      │  baseURL = http://127.0.0.1:8791/t/<id>/v1
      ▼
dsh-llm-pi-ai ──► dsh-openrouter-plus relay ──► https://openrouter.ai/api/v1
      │                 │ applies that session's preset to the body
      │                 │   service_tier / provider.sort / model variant
      │                 └ (loopback only — nothing in a browser ever dials it)
      │
      └── the page talks in-band, on the GUI's own origin:
          browser ──► dsh web server :3080 /__openrouter-plus/status
                              │ ctx.webServer.register + ctx.connection fence
                              └─ same handlers, same process
```

## Runtime facts this design relies on

- The only dependency-free way to influence the request body is `baseURL`, a real schema field
  of a pi-ai provider profile, editable through the Models settings.
- Provider **routes** are just keys under `providers:` in the `llm-pi-ai` row config; a route key
  need not name an installed provider. A route is `{ api, apiKeyEnv, baseURL, models[], headers?,
  displayName? }` and inherits nothing when its key is unknown — so a created route must carry the
  full `models` list.
- Settings navigation is a list slot (`settings.section`): one registration = one page, with a
  localized `label` thunk and an `order` seat. We take a page of our own at `order: 12` (right after
  Models), so the relay surface is not appended to a page owned by another feature.
- A plugin page has a second home. The profile lists this package in `dsh.profile.bundles`, so
  Plugins → Installed (the sidebar's plugin manager) already renders a card for it — title, version, the rows
  the patch declares, source, enable switch, Uninstall — with no body of its own. `plugins.bundle.config`
  is a `keyed`, root-scoped seat on that page (`view: 'page'` only; keyed by the **package** name, not
  the row id), rendered between the package description and its rows. Answering it puts the page
  there; the page's chrome (title, icon, crumb) is drawn by the Plugins page, not by us.
- `ctx.configEditor` (Host) exposes `entries()`, `configuration()` and
  `edit(entry, (current, inherited) => nextRawConfig)`; edits go through the normal Loader path, so
  a new route appears in the Models page / model picker once reconciliation completes.

## File map

| File | Owner | Contract |
| --- | --- | --- |
| `index.js` | lead | Host plugin entry: config normalization, lifecycle, control endpoints. |
| `lib/proxy.js` | relay-core | `createRelay(options) -> { start, stop, address, routes }`; also exports the response sniffer (`findUsage`, `findGenerationId`, `createUsageSniffer`) |
| `lib/metrics.js` | relay-core | `createMetrics(options) -> { record, snapshot, exportState, hydrate, dayKey }`; real-USD cost in local-day buckets, tokens as process counters |
| `lib/usage-store.js` | relay-core | `usageStorePath(env)`, `decodeUsageStore(raw)`, `readUsageStoreSync(path)`, `writeUsageStore(path, state)`; the persisted day table, atomic and advisory |
| `lib/reasoning.js` | config-bridge | `fillReasoning(route, { evidence, fallback }) -> { route, filled, unresolved }`; pure, no I/O |
| `lib/auto-repair.js` | index.js | `createAutoRepair({ repair, onPatched, onError, delayMs })`; debounce + serialise one repair pass, injectable timers, pure |
| `lib/models-sync.js` | models-page | `readLiveModels(payload)` → route entries; `annotateLive(models, existing)` → marks `inRoute`; `selectModels({ live, existing, selected })` → the new list. Pure, no I/O |
| `lib/server-tools.js` | relay-core | `parseToolsCatalog(payload, maxBytes)`, `normalizeServerTools(raw)`, `normalizeToolParameters(value)`, `toolEntries(ids, parameters)`, `mergeServerTools(current, entries)`, `applyServerTools(body, entries)`, `apiFormatOf(api)`, `toolSupportsApi(tool, api)`, `fetchToolsCatalog(upstream, { fetch, authorization })`; the server-tools catalog, config and wire merge. Pure except the one bounded catalog read |
| `lib/quantization.js` | relay-core | `normalizePrecision(raw) -> { floor, includeUnknown, allow }`, `precisionLabel(value)`, `PRECISION_IDS`, `QUANTIZATION_LEVELS`; the twelve-value enum materialised into the allowlist `provider.quantizations` accepts. Pure, no I/O |
| `lib/endpoints.js` | relay-core | `parseEndpoints(payload, maxBytes)`, `levelsFrom(endpoints)`, `survives(allow, levels)`, `fetchEndpoints(upstream, model, { fetch })`; per-endpoint precision for admission control. Injected fetch, no network in tests |
| `lib/providers.js` | relay-core | `parseProviders(payload, maxBytes)`, `sortProviders`, `groupProviders`, `findProvider`, `pinnedFacets`, `precisionLevels`, `tagsOf`, `readProviders(upstream, model, { fetch, authorization })`; the same listing read for *display* — full rows, dollars per million, the `latency`/`throughput` p50·p90 pair, groups in the model page's order. Injected fetch, no network in tests |
| `lib/routerplus.js` | provider-adapter | Provider detection and normalisation (`detectProvider`, `normalizeProvider`, `providerOfTarget`), RouterPlus presets and `applyRouterPlusRecipe`, public catalog parsing, model merge with `synthesizeModel`, provider rows and catalog fetch. Pure except the injected-fetch catalog read |
| `lib/routerplus-tools.js` | provider-adapter | The seven RouterPlus server-tool definitions and JSON schemas, `isRouterPlusToolId`, `normalizeRouterPlusToolParameters`, `/api/tools.json` parsing and bounded fetch |
| `lib/routerplus-usage.js` | provider-adapter | `parseRouterPlusGeneration`, `parseRouterPlusUsage`, `parseRouterPlusLimits`, `fillFromRouterPlusGeneration`; the per-attempt audit and the missing-field fill helper |
| `lib/config-bridge.js` | config-bridge | `createConfigBridge(options) -> { available, targets, removeRoute, repairRoutes, repointRoute, restoreRoute, listRoutes, reasoning }` |
| `lib/control-client.js` | terminal-outlet | `createControlClient({ origin }) -> { get, post, request, origin }`, `CONTROL_PREFIX`, `CONTROL_CLIENT_HEADER`, `CONTROL_CLIENTS`; one mount prefix, one header, one timeout, and `ControlUnavailable`/`ControlRejected` carrying a sentence rather than a stack |
| `lib/control-origin.js` | terminal-outlet | `createOriginResolver({ candidates, ownOrigin, host, port, portFallback, probe }) -> { resolve, invalidate, known }`, `probeRelay`, `loopbackOriginsOf`, `isLoopbackHostname`, `originOf`; the candidate order, the 30-second cache and the fallback scan. Injected fetch, no network in tests |
| `lib/tui-command.js` | terminal-outlet | `runTuiCommand({ rawInput, sessionId, model, client }) -> { kind, text }`, `parseInvocation`, the `format*` formatters, `TUI_COMMAND_NAME`/`TUI_COMMAND_ALIAS`/`TUI_INPUT_HINT`; text only — no socket, no colour, nothing over 80 columns |
| `lib/tui.js` | terminal-outlet | `installTui(ctx, { ownOrigin, sources, host, port, portFallback }) -> dispose`, `tuiCommandDefinitions`, `sessionIdOf`, `modelIdOf`; registers into `commands` when the composition has it, and logs one line without registering when it does not |
| `client.js` | models-page | `window.__ModuleLoader__.load(...)`; registers the `settings.section` page "OpenRouter Plus", the same page as the `plugins.bundle.config` body of the bundle (`dsh-openrouter-plus`), the `settings.models.provider-card` row extension, the composer preset chip and the `sidebar.footer.action` spend card + dialog. |
| `package.json`, `cordis.patch.yml`, `locale/`, `icon.svg` | lead | bundle manifest, inserted row, display metadata. |

Plain ESM JavaScript, **no build step, no third-party runtime dependencies** (Node ≥ 20 built-ins
only: `node:http`, `node:stream`, `node:url`, `node:util`, `node:crypto`). Every file must pass
`node --check`.

## Control endpoints (served on the GUI origin, plus a loopback copy)

All JSON. Path prefix is a constant `CONTROL_PREFIX = '/__openrouter-plus'`.

One handler table, two mounts: `ctx.webServer` at `kind: 'prefix'` (the page's path, behind
`ctx.connection.requestRejection`) and the relay listener (loopback, unauthenticated, for `curl` and
for a composition with no web server). The table is keyed by full path, so mounting it twice is a
dispatch call, not a second implementation.

| Method + path | Body | Response |
| --- | --- | --- |
| `GET /__openrouter-plus/health` | — | `{ ok: true, version, uptimeMs }` |
| `GET /__openrouter-plus/status` | — | `{ ok, version, address, bound, port, upstream, routes, tiers, controlPrefix, usageWidget: { enabled }, userTracking: { enabled, id }, precision: { default, floorBypassed: { count, byModel } }, metrics }` — `metrics` is the module's `snapshot()` (cost in USD, day buckets, model/tier rollups, recent rows) |
| `GET /__openrouter-plus/targets` | — | `{ available: boolean, reason?, sources: Source[], created: Created[], custom: Target[], tier: { default, presets }, precision: { default: { floor, includeUnknown, allow }, floors }, reasoning: { fill, levels } }` — the two profile preferences ride the answer the settings page already loads | |
| `POST /__openrouter-plus/routes/remove` | `{ name }` | `{ ok: true, name }` |
| `POST /__openrouter-plus/routes/repair` | — | `{ ok: true, patched: Patch[], unresolved: Unresolved[], owned: string[], changed: boolean }` |
| `GET /__openrouter-plus/models?route=&upstream=` | — | the live catalogue for one route, each model marked `inRoute` |
| `POST /__openrouter-plus/models/add` | `{ route, upstream?, models: string[] }` | `{ added, already, unknown, total, filled, changed }` |
| `POST /__openrouter-plus/routes/attach` | `{ route, upstream, id? }` | `{ ok: true, route, baseURL, changed, target: { id, upstream, tier } }` |
| `POST /__openrouter-plus/routes/detach` | `{ route, id }` | `{ ok: true, route, baseURL, changed, target: { id, upstream, tier } }` |
| `POST /__openrouter-plus/targets/register` | `{ upstream, id? }` | `{ ok: true, created, target: { id, upstream, tier }, mount, baseURL }` |
| `POST /__openrouter-plus/targets/remove` | `{ id }` | `{ ok: true, id }`, or `409 { error, route }` while a provider still uses it |
| `GET /__openrouter-plus/tier?session=<id>` | — | `{ ok, session, preset, wire: { serviceTier, sort, variant }, chosen, default, presets }` — what that Session applies *now* |
| `POST /__openrouter-plus/tier` | `{ session, preset }` (or a tier-era `tier`) | the same body; `preset: null`/absent clears. **Memory only** |
| `POST /__openrouter-plus/tier/default` | `{ preset }` (or `tier`) | `{ ok, default, presets }`; one config write, because it is a preference. An absent preset means `none` |
| `GET /__openrouter-plus/precision?session=<id>` | — | `{ ok, session, precision: { floor, includeUnknown, allow }, inherited, source: 'session' | 'default', chosen, default, floors }` — what that Session applies *now*; `allow` is `null` for `any` |
| `POST /__openrouter-plus/precision` | `{ session, precision: { floor, includeUnknown } }` | the same body; a Session choice, **memory only**, cleared by an absent/null `precision` |
| `POST /__openrouter-plus/precision/default` | `{ precision }` | `{ ok, default, floors }`; one config write on the `precisionFloor` key |
| `GET /__openrouter-plus/providers?model=<id>` | — | `{ ok, model, fetchedAt, cached, providers: ProviderRow[], groups: [{ id, tags }] }`; the model's live endpoints, `400` without a `/`-qualified model id, `200` with an empty list and an `error` when the read fails. A row's `latency`/`throughput` is a `{ p50, p90 }` pair or `null`, and only a keyed read populates them |
| `GET /__openrouter-plus/provider-facts` | — | `{ ok, providerFacts: { precision, price, uptime, throughput, latency, percentiles, sort } }` — which facts an endpoint row states, whether speed prints p50 alone or with p90, and the order the list reads in (`default`, `throughput`, `latency`, `uptime`, `input`, `output`, `cacheRead`) |
| `POST /__openrouter-plus/provider-facts` | `{ providerFacts }` | `{ ok, providerFacts }`; one config write on the `providerFacts` key. A partial body is normalised rather than refused, so a hand-edited row reads the same as the page's checkboxes. The sort travels in the same object, so the flags, the percentiles and the order cost one write and one relay reload |
| `GET /__openrouter-plus/provider?session=<id>&model=<id>` | — | `{ ok, session, provider: { tag, name, tier, precision } | null, chosen, model, available }`; what that Session pins *now* |
| `POST /__openrouter-plus/provider` | `{ session, provider, model? }` | the same body; `provider: null` clears. **Memory only.** A slug the model's listing does not offer answers `404` |
| `GET /__openrouter-plus/server-tools?session=<id>&refresh=1` | — | `{ ok, session, catalog, default, parameters, chosen, effective, inherited, fetchedAt, catalogError }` — the live server-tools catalog (read from `GET <upstream>/tools` with the caller's key, cached for `TOOLS_TTL_MS`), the profile preference, and what that Session would send now |
| `POST /__openrouter-plus/server-tools` | `{ session, tools }` | the same body; `tools: null` (or absent) hands the Session back to the profile default, `[]` is an explicit none. **Memory only**, like `/tier`, `/precision` and `/provider` |
| `POST /__openrouter-plus/server-tools/config` | `{ default, parameters }` | `{ ok, serverTools }`; one config write on the `serverTools` key. Unknown default ids are refused when the catalog is loaded |
| `POST /__openrouter-plus/widget` | `{ enabled: boolean }` | `{ ok: true, usageWidget: { enabled } }`; one config write — the sidebar card's preference (`usageWidget` on the plugin row). A non-boolean `enabled` is a `400` |
| `GET /__openrouter-plus/user-tracking` | — | `{ ok: true, userTracking: { enabled, id } }`; read from the live plugin row, not the boot snapshot, so a toggle is visible before the reload lands |
| `POST /__openrouter-plus/user-tracking` | `{ enabled: boolean }` | `{ ok: true, userTracking: { enabled, id } }`; one config write on the `userTracking` key. Turning it on mints `dsh-<32 hex>` when no id is stored; turning it off keeps the id, so a re-enable sends the same value. A non-boolean `enabled` is a `400` |
| `GET/POST /__openrouter-plus/routerplus/routing` | `?session=&model=` or `{ session, model?, preset?, pin?, maxPrice? }` | The RouterPlus Session routing state: preset, provider pin and price cap. Memory only; `null` clears a field |
| `POST /__openrouter-plus/routerplus/routing/default` | `{ preset?, maxPrice? }` | Profile defaults under `routerplus.defaultPreset` and `routerplus.maxPrice` |
| `GET /__openrouter-plus/routerplus/usage` | `?route=&model=&upstream=&refresh=1` | Balance, recent attempts and effective limits from the RouterPlus API, using the route key and a 10 s cache |

Every target carries `provider: 'openrouter' | 'routerplus'`. The target registry defaults it from the
hostname (`openrouter.ai` or `routerplus.com` and their subdomains); unknown hosts default to
`openrouter`, and the settings page can change it. The relay passes the target provider to the
recipe resolver, response metadata capture, generation lookup and `onModelSeen`. The global
`upstream` has a `provider` field with the same values. RouterPlus uses
`routerplus.serverTools` and the `routerplus.*` control routes; the existing `serverTools` key and
`/tier`, `/precision`, `/provider` routes stay OpenRouter-only.

A write must carry an `x-oorp-client` header naming an accepted front door (`web` or `tui`); the
relay answers `403` otherwise (a cheap cross-site-request guard: a foreign origin cannot add that
header without a preflight the relay refuses). Every write route in the table is a `POST`. Every
response carries CORS headers limited to loopback GUI origins.

### The target table and the per-provider switch

`targets` is the plugin's own durable state, and it is the only state the switch needs:

```yaml
targets:
  acme-gw-9f3a: { upstream: https://api.acme.dev/v1, tier: flex }
```

- **Shape.** `Object<id, { upstream, tier }>`. `id` must match `^[a-z0-9][a-z0-9_-]{0,31}$` (it is a
  path segment); `upstream` must be absolute `http(s)`; `tier` is one of the tier names or `null`
  (pass-through). Anything else is dropped by `normalizeTargets()` rather than guessed at.
- **Id allocation.** `idForTarget(upstream)` = a slug of the host plus a 4-char base36 digest of the
  URL, so the same endpoint always maps to the same id. Registering twice is a no-op: the write is
  skipped when the table already holds that `{ upstream, tier }`.
- **Where it lives.** In this plugin's own profile row (`options.id = 'openrouter-plus'`), written
  through the same `configEditor` the bridge uses. Never inside a `llm-pi-ai` provider entry: that
  object is schema-validated by `dsh-llm-pi-ai`, so plugin bookkeeping there would be rejected.
- **Read the live table, not the boot snapshot.** A control request can follow a write this same
  process made, and `config.targets` is frozen at boot (`ownTargets()` re-reads the editor row and
  falls back to the loaded copy when there is no editor).
- **`baseURL` in a snapshot is the stored value, verbatim** (a mount for an attached row, padding and
  all). `targetId` is reported alongside it for exactly that reason: the *upstream* of an attached
  row is not in the provider entry any more, it is in `targets`, so a snapshot consumer resolves the
  endpoint from the table rather than from the row.
- **A target write reloads this plugin.** The table lives in the plugin's own config row, so
  `configEditor.edit` makes the Loader re-apply it: the listener rebinds and any HTTP response still
  in flight on it can be cut. That is why the table is written *first* and the provider row second —
  a cut leaves an unused target (harmless, removable) rather than a provider pointed at a mount with
  no endpoint behind it — why every control write is idempotent, and why the client treats a cut as
  "unknown" and reconciles from `/targets` instead of reporting a failure.
- **The switch (attach/detach)** is the composition: `ensureTarget()` records the endpoint and
  returns `baseUrlFor(id, tier)`; `bridge.repointRoute()` moves exactly one provider row onto that
  mount; `bridge.restoreRoute()` moves it back to `target.upstream`. Both planners skip the write and
  report `changed: false` when the row is already where it was asked to point, so a double-click
  cannot churn the profile.
- **Ownership.** A route whose `baseURL` is under the relay origin is not repointed by `attach` (it
  is already ours — that is `repairRoutes` territory); only `restoreRoute` may move a
  relay-backed route away, and only to the upstream recorded for it. A target whose upstream is the
  relay itself is rejected at resolve time *and* proxying time, so a mis-typed endpoint cannot make
  the relay call itself.
- **Attach is tolerant about what it is told.** A caller that only knows the row may echo the mount
  back as `upstream`: anything under the relay origin is not an endpoint, so the recorded upstream
  wins. A *real* different endpoint on an already-attached row is refused (`detach` first) rather
  than silently applied, and a row whose target has disappeared from the table is refused with an
  explicit message instead of being re-homed to a guess.
- **Removal refuses while in use.** `POST /targets/remove` answers `409` with the owning provider key
  when a row still points at that mount: deleting the mount first would turn that provider's next
  request into a `404` from our own listener.

### Config writes must step out of the HMR transaction

`configEditor.edit()` serialises its write through `hmr.runExclusive()`, which **rejects** when
called while another transaction is already executing (`HMR transactions cannot be nested`). A
listener created during plugin activation inherits that activation's `AsyncLocalStorage` context —
silently, because the leak travels through the accept path — so every request the relay serves looks
like a nested transaction: route creation failed with exactly that message while the read endpoints
kept working.

`outsideHmrTransaction(ctx, operation)` in `index.js` clears the store for the duration of the
mutation via `hmr.executing.exit()`. Only the synchronous entry matters: `runExclusive` reads the
store when it is called, then owns its own context for the actual work. The helper degrades safely
when HMR is absent, `ctx.get('hmr')` throws, or the service has an unexpected shape. It is exported
so `test/host.test.mjs` can prove the escape against a real `AsyncLocalStorage`.

## `lib/proxy.js`

Target mounts (alongside the legacy tier mounts):

- `/t/<targetId>/<tier>/v1/…` — forwards to that target's own upstream with `<tier>` injected;
  `/t/<targetId>/v1/…` forwards with **no** `service_tier` key written at all.
- `/t/` is a reserved namespace, matched before configured `routes`, so a route key cannot shadow a
  target. `parseTargetMount` consumes the mount's `/v1`; the remainder is sliced from the original
  pathname (percent-encoding and repeated slashes survive) and appended to the target's upstream
  after trailing-slash stripping, with the base query merged into the request query.
- `createRelay({ …, resolveTarget })`, `resolveTarget(targetId) -> { upstream, tier } | null` (a
  promise is awaited). The relay reads only those two fields and never touches config. The mount
  shape decides *whether* a pinned tier is written; the resolver's `tier` supplies the value.
- `resolveSessionRecipe(session, model) -> { preset, serviceTier, sort, variant, precision, quantizations } | string | null` (a
  promise is awaited) is the per-Session seam, and it is asked **after** the mount shape and pins
  nothing itself: a recipe whose levers are all `null` and whose `quantizations` is `null` is the
  pass-through preset, and it is an answer, not a missing one. The `model` argument exists for the
  precision floor: whether a filter may be sent at all depends on that model's endpoint pool, so the
  resolver cannot answer without it.
- Rejections happen before any upstream call: unknown target → `404` in the legacy unknown-mount
  shape; unusable upstream (missing, non-`http(s)`, carrying credentials) → `400`; a target pointing
  back at this listener → `400` "refusing to proxy it to itself".
- Responses carry `x-oorp-target: <id>` on target mounts only; `x-oorp-upstream` reports the origin
  (never the configured path) and `x-oorp-tier` keeps its existing meaning (`passthrough` when
  nothing is pinned). `x-oorp-precision` is always present and reports the floor: its id when
  `provider.quantizations` was written, `bypass` when a floor was configured but could not be
  admitted for that model, `any` otherwise. `x-oorp-user` names the identifier that actually rode
  *this* request — a JSON object body was rewritten — and `none` when nothing was written: the
  switch is off, the request carried no body (a `GET`), or the body was not a JSON object and was
  forwarded untouched. Like the other `x-oorp-*` headers it is present on **forwarded** responses
  only; a relay-generated `400`/`502` carries none of them.

### The user identifier is an installation preference, not a recipe lever

OpenRouter's `user` field is the one request-body field this plugin sends that is about the
*person* rather than the request: an endpoint whose data policy requires a user identity cannot
isolate abuse per end user without it, so every request from the account shares one upstream
identity. It is therefore **off by default**, and it is deliberately not part of a recipe:

- **Not per Session.** A recipe is a routing decision that belongs to one conversation (tier,
  comparator, floor, pin). The identifier belongs to the installation — one person, one profile —
  so it is a relay option read once at creation (`createRelay({ user })`), and the relay writes it
  on every forwarded JSON body without asking a resolver. A request with no advertised Session
  still carries it; a request whose Session resolved no recipe still carries it.
- **Not a derived value.** It is `dsh-` plus 16 random bytes, minted when the switch is turned on
  and stored in the plugin row (`userTracking: { enabled, id }`) — not a hash of the hostname, the
  profile path, a session id or a key. Turning the switch off keeps it, so the upstream identity is
  stable across toggles and restarts; a hand-written `id` (a registered external user, say) is used
  verbatim.
- **Not a strip.** The four routing levers are stripped by the pass-through preset because the
  relay owns them. `user` is only written when configured: an off switch must not delete a value a
  client set deliberately. On *is* authoritative — when the switch is on, a `user` the caller sent
  is replaced, because the operator asked for the requests this relay carries to carry the
  installation's identity, and two identities in one request is not a coherent choice.
- **Every mount, not just OpenRouter.** The identifier is written into every forwarded JSON body,
  so a custom `/t/<id>` target receives it too. The relay cannot know which gateways require an
  identity or which reject an unknown field; the switch is global, and its help text says so.
- **Admission is trivial; visibility is not.** The relay reports the value it sent in
  `x-oorp-user`, and `/status` carries `{ enabled, id }` so the settings page can print what is
  being sent instead of only that the switch is on.


```js
/**
 * @param {object} options
 * @param {string} options.host          e.g. '127.0.0.1'
 * @param {number} options.port          preferred port; falls forward when busy if portFallback
 * @param {boolean} [options.portFallback=true]
 * @param {string} options.upstream      e.g. 'https://openrouter.ai/api/v1' (no trailing slash)
 * @param {Record<string,string|null>} options.routes
 *        map of mount path -> tier, e.g. { '/flex/v1': 'flex', '/v1': null }
 * @param {(session: string, model: string|null) => object|string|null} [options.resolveSessionRecipe]
 *        per-Session preset and precision floor, applied after the mount shape on any mount.
 *        `model` is the body's model id: a floor may only be admitted per model pool.
 * @param {(session: string) => string|null} [options.resolveSessionTier]
 *        tier-era spelling of the same seam: a bare tier string
 * @param {string|null} [options.user]
 *        the OpenRouter `user` identifier every forwarded JSON body carries, or null for
 *        none. An installation-wide identity, so it is read once here rather than resolved
 *        per Session; a value that is not a non-empty string is treated as null.
 * @param {Record<string, (req,res)=>Promise<void>|void>} [options.control]
 *        absolute pathname -> handler, checked before proxying
 * @param {(entry: object) => void} [options.onRecord]   per-request metric sink
 * @param {(model: string, authorization: string|null, destination: string) => void} [options.onModelSeen]
 *        a hint that a request named a model, with the caller's own Authorization value and the
 *        absolute URL it is being forwarded to; never awaited, never allowed to fail the request.
 *        The Host spends it on one authenticated listing read (speed facts) and keeps the rows,
 *        not the key — and uses `destination` to refuse a request that went to another upstream.
 * @param {(level, message, detail) => void} [options.log]
 * @param {number} [options.upstreamTimeoutMs=0]  0 = no timeout (long SSE streams)
 * @param {string} [options.version]
 */
export function createRelay(options)
```

### The precision floor, and why the relay does not decide it

`applyRecipe` owns `provider.quantizations` the way it owns `service_tier`: the key is merged into the
caller's `provider` object, which is never replaced, so `only`, `order`, `allow_fallbacks` and
`ignore` survive a floor exactly as they survive a preset switch. A `null` list strips the key and
never creates `provider` on its own.

Whether a filter is safe to send is **not** the relay's decision. Excluding every provider is a hard
upstream failure (`404`), and a floor like `full-width` leaves some models with no eligible endpoint
at all — DeepSeek V3.2 is one, with no `fp16`/`bf16` endpoint to its name. So `index.js` answers that
question in `resolveSessionRecipe(session, model)` after reading the public listing
`GET /models/{author}/{slug}/endpoints`. That listing is cached for ten minutes (cap 200 models,
single-flight, and a failed or `404` read is cached as empty for the same window), and it is **never
awaited on the request path**: on a cold cache the request goes out unfiltered, the cache warms in the
background, and `precision.floorBypassed` in `/status` records it per model. A floor is a quality
preference, not a correctness requirement, so a miss costs one unfiltered request instead of a failed
turn. The `any` floor reads nothing and writes nothing, which is what keeps an unconfigured profile
byte-identical to one that predates the feature.

### Server tools

`applyRecipe` also merges `recipe.tools` — the `openrouter:*` entries the Host built from the
Session's chosen ids and the profile's `serverTools.parameters` — into the body's `tools` array
through `applyServerTools` (`lib/server-tools.js`). The merge is additive: the client's own
function tools stay byte-identical, an entry with the same `type` is replaced with the configured
parameters, and a non-array `tools` value is left alone. An empty list is a no-op, so a profile
that never configured a tool sends exactly the body it sent before. A pin still writes its
`provider` block and the tools beside it; a request naming an OpenRouter preset uses
`PRESET_DEFERRAL` (which carries `tools: []`), so the preset decides alone.

A subagent is a separate Session with its own id. `toolsForSession` walks the parent chain
(`parentSession` on the DSH session header, resolved through the `sessions` service and cached
for 60 s) and uses the nearest ancestor's chosen tools when the child has no choice of its own;
an explicit child choice wins, and the profile default is the fallback. `/server-tools` reports
`source: 'session' | 'parent' | 'default'` and the `parent` id it inherited from.

The Host also tells the live Agent about the selection: `POST /server-tools` and an
`agent/created` listener queue a short note through `agent.inject()` when the effective set is
non-empty (and a "no longer selected" notice when cleared). That is a DSH-side context note,
not part of the relay's body merge.

The catalog is not the relay's business: the Host reads `GET <upstream>/tools` with the caller's
own `Authorization` (captured from the last relayed request, or read from a provider row's
`apiKeyEnv`), caches it for `TOOLS_TTL_MS`, and serves it at `/server-tools`. The relay only
sees the already-built entries in the recipe.

Returned object:

```js
{
  start(): Promise<{ host: string, port: number, origin: string }>,
  stop(): Promise<void>,
  address(): { host: string, port: number, origin: string } | undefined,
  resolveRoute(pathname: string): { prefix: string, tier: string | null, upstreamPath: string } | null,
}
```

Behaviour that the caller relies on:

1. **Mount matching** — longest `routes` key that is a prefix of the pathname and ends on a segment
   boundary (`/flex/v1/chat/completions` matches `/flex/v1`, not `/fle`). The mount is stripped;
   the remainder is appended to `upstream`. `/v1/...` with a `null` tier is a pure passthrough.
2. **Recipe application** — for `POST` with a JSON body, parse it and apply the resolved recipe
   (`applyRecipe`): `service_tier` is set or deleted, `provider.sort` is *merged* into whatever
   `provider` object the caller sent (never replacing `only` / `order` / `allow_fallbacks`), and the
   relay-owned `:floor` / `:nitro` suffix is appended to or stripped from `model`. Applying the
   pass-through preset is a real action: it deletes a tier the client pinned. Invalid JSON or a
   non-JSON content type is forwarded untouched (never throw at the client).
3. **Streaming** — the upstream response is piped straight through, unbuffered, so SSE deltas keep
   their timing. `accept-encoding: identity` is sent upstream (no gunzip/re-chunk), `host` and
   `content-length` are rebuilt, everything else (notably `authorization`) is forwarded verbatim.
4. **Timeouts** — no request timeout on the server and no upstream timeout unless configured, so a
   long completion is not cut. Client aborts propagate upstream.
5. **Metrics** — `onRecord` receives one entry per proxied request:
   `{ at, tier, preset, sessionId, model, servedModel, servedTier, streaming, status, ms, bytes,
   promptTokens, completionTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, costUsd,
   upstreamCostUsd, upstreamPromptCostUsd, upstreamCompletionCostUsd, serverToolCostUsd, byok,
   genId }`. `tier` is the wire field that was sent (if any), `preset` the outcome the Session
   picked — a sort preset sends no tier, so these two are not the same thing; `model` is what the
   request asked for while `servedModel`/`servedTier` are what answered (a fallback can change them).
   Usage is read from a `usage` object in a non-streaming JSON body or in the tail of an SSE stream;
   a bounded head copy keeps the `gen-…` id of a stream that was aborted before its usage chunk.
   **Cost fields are `null` when the provider did not report them** — zero is reserved for a free
   endpoint that really said zero — and the sniffer never alters the bytes it inspects.
6. **Errors** — an unreachable upstream yields a `502` JSON body `{ error: { message } }`; no stack
   traces leak to the caller.

### A provider pin, and why it replaces the other levers

`applyRecipe` normally writes the relay's four fields one at a time. A `pin` is different in kind: it
**returns early** and hands the body to `applyPin`, because the slug it names already carries a tier
and a precision. Leaving `service_tier` or `provider.quantizations` beside `only` is at best
redundant and at worst the source of an upstream error — a floor of `fp8` next to a pinned `fp4`
endpoint excludes the endpoint that was asked for, which is a `404`, not a degrade. So the pin path
*removes* what it contradicts (`service_tier`, `quantizations`, `ignore`, a `:floor`/`:nitro` model
variant) and writes exactly two fields:

```js
provider.only = [tag]          // the allowlist that makes the slug a decision
provider.allow_fallbacks = false  // and the field that stops the router drifting off it
```

`sort` and `order` are deliberately left alone: over a one-element allowlist they are inert, and the
relay does not police fields it did not write. The pair is idempotent — a second pass over an
unchanged body reports `false`, which is what keeps the "never re-serialise an unchanged body"
promise.

Two headers report the outcome, and both are always present rather than conditional:

- `x-oorp-pin` — the slug that was routed to, `bypass` when a pin was configured but withheld
  (admission had not read the listing, or the model no longer lists that endpoint), `none` when
  nothing was pinned. A withheld pin falls back to the Session's preset rather than failing, so
  without this header the only symptom would be a request that quietly went elsewhere.
- `x-oorp-precision` — reports `any` while a pin is force. That is not a bypass: the pin *superseded*
  the floor, so no include list was withheld by mistake.

Admission lives in the Host, not the relay, for the same reason the floor's does: `only` is an
allowlist, so a stale slug would exclude every endpoint. `admittedPin(slug, model)` reads the same
synchronous cache the floor reads and answers `null` on a miss while warming it, so the request path
never waits on a public GET.

## `lib/metrics.js`

Two facts live here and the code keeps them apart: **cost** is the money OpenRouter charged, read off
each response's `usage.cost` (so it already reflects the endpoint that served — flex, priority,
ultrafast, a `:floor` endpoint, an upstream fallback); **tokens** are counters since this process
started, plus a `multiplier` view used only to compare tiers. A multiplier is a weight, never money,
and it is not allowed to stand in for `costUsd`.

```js
/**
 * @param {object} [options]
 * @param {number} [options.recentLimit=50]
 * @param {Record<string, number>} [options.tierMultipliers]   default: see below
 * @param {number} [options.dayLimit=USAGE_DAY_LIMIT]
 */
export function createMetrics(options)

// record(entry)   entry: { at?, tier?, preset?, model?, servedModel?, servedTier?, sessionId?,
//   status?, ms?, bytes?, streaming?, promptTokens?, completionTokens?, cacheReadTokens?,
//   cacheWriteTokens?, reasoningTokens?, costUsd?, upstreamCostUsd?,
//   upstreamPromptCostUsd?, upstreamCompletionCostUsd?, serverToolCostUsd?,
//   byok?, genId? }
// snapshot() -> {
//   startedAt, uptimeMs, requests, errors, streamingRequests,
//   promptTokens, completionTokens, tokens, bytes,
//   costUsd,                     // money across the retained window
//   todayUsd,                    // the local calendar day in progress
//   byTier: Record<string, { requests, promptTokens, completionTokens, tokens, multiplier,
//                            effectiveTokens, costUsd }>,
//   byModel: Row[],              // today's models, sorted by costUsd then tokens (both desc)
//   byModelAll: Row[],           // the retained window's models, same ordering
//   bySession: Array<{ session, requests, promptTokens, completionTokens, costUsd, lastAt }>,
//                                // per relayed session, cost desc, process-local, capped
//   days: Array<{ date, requests, promptTokens, completionTokens, costUsd }>,  // newest first
//   effectiveMultiplier, tierMultipliers,
//   recent: entry[]              // newest first, capped at recentLimit; carries every field
//                                // above, plus promptCostUsd/completionCostUsd (the split)
// }
// exportState() -> { version: 2, counters, tiers, sessions, recent, days }  // a reload keeps all of it
// hydrate(state)                                 // replaces the day table; bad rows are skipped
// dayKey(atMs) -> 'YYYY-MM-DD'                   // the local day, exported for callers/tests
```

Rules the surfaces depend on:

- **Local calendar days, not UTC and not "since start".** `dayKey()` is the local
  `YYYY-MM-DD`, because "today" on the card and `todayUsd` are phrased in the user's own day.
  `USAGE_DAY_LIMIT` (14) bounds the window: a new bucket older than the window is dropped as it is
  created, oldest days go first, and each day keeps rollups for at most `USAGE_MODEL_LIMIT` (40)
  models — the cheapest tail is dropped from the *rollup*, while the day's totals still count every
  request.
- **Null is a fact; zero is a claim.** `costUsd: null` (a failed call, an aborted stream, no usage
  block) stays `null` in `recent` and adds no money; a reported `0` stays `0` and is preserved as a
  free call. The same guard runs at ingest: non-finite, negative or absurd amounts become 0 rather
  than poisoning every later total, and unusable token counts become 0.
- **A call that reported nothing is still traffic.** It increments `requests`/`errors` and the day's
  request count, but creates no model row: an empty line would push a real model down the card.
- **`servedModel`/`servedTier` describe what answered; `model`/`tier` describe what was asked.**
  `preset` is the outcome a person picked, which a sort preset sends without a tier at all.
- **Money persists, traffic does not.** `exportState()` carries the day buckets only — cost, tokens
  and model rollups per day. The `recent` ring, the global counters and `byTier` (including its
  `costUsd`) stay process-local: replaying them after a reload would attribute requests that no
  longer exist.
- `snapshot()` must stay cheap and non-throwing for a stats endpoint polled every few seconds, and
  `recent` must never grow past `recentLimit`.

Default multipliers (OpenAI/OpenRouter tier pricing): `flex: 0.5`, `scale: 1.0`, `auto: 1.0`,
`default: 1.0`, `priority: 2.0`, `fast: 2.0`, `ultrafast: 4.0`, and `null/unset: 1.0`.
`effectiveTokens = (promptTokens + completionTokens) * multiplier`, and `effectiveMultiplier` is the
weighted average across tiers with traffic. See `docs/USAGE.md` for the user-facing cost semantics.

## `lib/usage-store.js`

The persisted half of the cost telemetry: the one number the plugin cannot recompute once the
response is gone.

```js
export const USAGE_STORE_VERSION = 1
export const USAGE_STORE_MAX_BYTES = 256 * 1024

export function usageStorePath(env = process.env)   // $DSH_HOME/storages/dsh-openrouter-plus/usage.json
export function decodeUsageStore(raw)               // envelope only: { version: 1, days: object[] } | null
export function readUsageStoreSync(path)            // decoded snapshot or null; never throws
export async function writeUsageStore(path, state)  // boolean; false = refused or failed, never throws
```

- **Synchronous read at start.** The relay must not begin forwarding before the day table is loaded,
  or the first requests of a reload could be overwritten by the hydrate landing a tick later.
- **Atomic, owner-only, bounded.** A write lands through a temp file beside the target plus a rename,
  mode `0600`; an unencodable snapshot or one over 256 KiB is refused with `false`. The caller keeps
  serving: a failed write is not a failed request, and the numbers stay in memory for the next flush.
- **Advisory on read.** A missing, corrupt, oversized or unknown-version file answers `null` — "no
  history yet". `decodeUsageStore` validates only the envelope (`version` exactly 1, `days` an
  array); `metrics.hydrate` validates every row, so one bad day is dropped instead of the whole
  snapshot.
- **Who drives it.** `index.js` reads it at plugin start (`metrics.hydrate`), writes on a 5 s
  debounce after traffic and flushes on dispose. With zero day buckets the flush is skipped, so a
  Host that never carried a request creates no file in the user's home directory.

## `lib/config-bridge.js`

```js
/**
 * @param {object} options
 * @param {import('@deepseek-ai/cordis').Context} options.ctx
 * @param {(level, message, detail) => void} [options.log]
 * @param {() => { host: string, port: number }} options.origin   live relay address
 * @param {string[]} options.tiers                                 accepted tier names
 */
export function createConfigBridge(options)

// available(): boolean                       // ctx.configEditor present?
// targets(): Promise<{                       // read-only snapshot for the UI
//   sources: Array<{ key, displayName, api, apiKeyEnv, baseURL, modelCount, attachedTier?, targetId? }>,
//   created: Array<{ name, source, tier, baseURL, modelCount, targetId? }>,
// }>
// removeRoute({ name }): Promise<{ name }>
// repairRoutes(): Promise<{ patched, unresolved, owned, changed }>
// repointRoute({ route, baseURL }): Promise<{ name, from, to, changed }>   // planRepoint
// restoreRoute({ route, baseURL }): Promise<{ name, from, to, changed }>   // planRestore
// listRoutes(): Promise<Array<{ name, source, tier, baseURL, modelCount }>>
// reasoning(): { fill: 'never'|'evidence'|'default', levels: string[] }
```

Rules:

- The target row is the entry whose `name` is `@deepseek-ai/dsh-llm-pi-ai`. Use
  `configEditor.configuration()` for read, and `configEditor.edit(entry, change)` for write.
- `change(current, inherited)` must return the **effective** providers map (`inherited` merged under
  `current`) so a route that only exists in an inherited layer survives the write.
- **No route is ever created.** The tier is applied to a request, not encoded in a provider row, so
  the bridge only ever *moves* an existing row (`repointRoute`/`restoreRoute`), adds reasoning
  capability to rows that point at the relay, and removes rows the operator asks it to remove. An
  older release cloned a route per tier; `inferSource` survives so a route left over from it is
  still attributed to its source.
- **Ownership test:** a route belongs to this plugin iff its `baseURL` starts with the relay origin.
  `removeRoute` refuses (throws a clear error) for any other route. Never mutate a route the plugin
  did not create.
- **`planRepoint` / `planRestore` are the two halves of the per-provider switch.** `repointRoute`
  moves a provider the operator already had (`baseURL` = their own endpoint) onto a relay mount,
  leaving `api`, `apiKeyEnv`, headers and `models` byte-identical; it refuses a route that is
  already relay-backed (`planRepair` territory — rewriting it would fight the owner) and refuses a
  target that is the relay itself. `restoreRoute` is the inverse and the only
  path allowed to move a relay-backed route away. Both report `changed: false` and skip the write
  when the row already points where it was asked to, so a repeated click cannot churn the profile.
  Neither writes plugin bookkeeping into the provider entry: the endpoint they need lives in the
  plugin's own `targets` table, and the tier never belongs to a row at all.
- Reject a remove whose name the plugin does not own; reject an unknown `route`.
- **Reasoning capability is not inherited by a new provider key.** `dsh-llm-pi-ai` resolves a model's
  `reasoning` from the model's own `reasoningEfforts`, then from the *installed catalog* entry for
  that provider key. A route this plugin invents has no catalog entry, so an unfilled model
  materializes as `reasoning: false` and the composer renders "This model provides no reasoning
  effort levels." `planRepair` therefore runs `lib/reasoning.js` over every owned route; both keep a declared map byte-identical, prefer a sibling
  variant's declaration over the configured fallback, and report the rest as `unresolved` instead of
  guessing. Filling is opt-out (`reasoningEfforts: false`), and an opted-out model is never filled:
  `lib/reasoning.js` tests `false` before it tests for a usable map, so the deliberate "no levels"
  answer survives every `planRepair` pass.
- **The capability is re-applied after edits, not just at creation.** One shipped editor destroys it:
  `adopt()` in `@deepseek-ai/dsh-client-ui-settings-models` rebuilds a model picked from the catalog
  as `{ id, name, contextWindow, maxTokens, input }`, so re-selecting models on a relay route strips
  `reasoningEfforts` — and with it the composer's effort selector — while looking like an ordinary
  edit. `lib/auto-repair.js` schedules an idempotent `planRepair` pass on every config settle:
  `settings/document-updated` (a config revision landed), `app-boot/config-reload` (profile patches
  were reconciled — the path a Models write takes) and `llm/adapters-updated` (route topology moved),
  debounced so a burst writes once, serialised so two passes never overlap, with one queued pass for
  a change that lands mid-pass. Nothing is written when nothing is missing, which is also why the
  repair's own write cannot start a loop: the second pass finds no gaps and stops. Disabled with
  `autoRepairReasoning: false`; the manual `POST /routes/repair` stays for "do it now".

## `client.js`

The browser artifact is a single `window.__ModuleLoader__.load({ id: 'dsh-openrouter-plus',
factory(require) { ... } })` call (see the decoration template). Inside:

- `const React = require('react')` — never install a second React.
- `inject: ['slots', 'locale']`; register a locale namespace (`dsh-openrouter-plus`) with `en` and
  `zh` dictionaries through `ctx.locale.register(ns, { en, zh })` and bind it.
- `ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'openrouter-plus', order: 12, label: () => t('nav') }, pageFor('settings')))` — one seat in Settings navigation rendered as a full page (720 px column, `h2` title, intro line), not a card appended to another feature's page.
- `ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config', key: 'dsh-openrouter-plus' }, pageFor('plugins')))` — the same body on the bundle's own Plugins page (Plugins → Installed → OpenRouter Plus). This is the sidebar's plugin manager, not Settings → Built-in plugins, which is a read-only inventory. Three details, each of which fails quietly when wrong:
  - **The key is the bundle's package name.** `openrouter-plus` (the row id in `cordis.patch.yml`) and the locale namespace are both wrong; a key nothing matches renders nothing, and the card keeps showing a version and an Uninstall button as if the plugin had no settings at all.
  - **`view` is always `'page'`.** Bundle configuration has no summary form, so the seat cannot be told apart from the owner props. It travels as our own `seat` prop through a per-seat component (`pageFor`), and `pageChrome()` drops the `h2` and the intro line in the Plugins seat — that page already draws the package title, its version and its `package.json` description above the body.
  - **The host-owned `form` prop goes unused.** It is a `ConfigPageForm` over the DSH settings service (`state`/`mutate` against a settings entry); everything here reads and writes the control API instead. Wiring it up would create a second source of truth for the same settings.
- **The relay and the page update independently.** A Host restart re-applies `index.js`; the page
  keeps the client bundle it already evaluated until the document is reloaded, because the loader
  fetches each bundle once per document. So the client reads both payload shapes: `/tier` answers
  `preset` now and `tier` in the tier-era answer, `/targets` answers `tier.presets` or the older
  `tier.tiers` — a missing key degrades a picker to the built-in preset list instead of throwing the
  page out of its boundary. `__test` on the module object exports those readers for
  `test/client.test.mjs`; the loader ignores it.
- The page polls `/__openrouter-plus/status` **on its own origin** every 3 s (and once on mount;
  clear the timer on unmount), renders connection state, one pinned base URL per preset
  (`pinnedMounts()`, which
  folds `/auto/v1`, `/fast/v1` and `/scale/v1` onto the mount that means the same thing) with copy
  buttons, live counters, the money rows (today and the retained window, plus cost per preset, all
  hidden on a Host that reports no cost rather than shown as `$0`), and a
  "routes on this relay" block that reads `/targets`, sets the profile **Service tier for new
  sessions** (`POST /tier/default`) together with a short table of what each preset sends, and posts
  `/routes/remove` — all with the `x-oorp-client: web` header. The per-Session control is the
  composer chip, not this page. The split is deliberate: the picker is a preset switch, the page
  explains what each pin does. The same section carries the **Show spend card in the sidebar**
  switch, driven by `POST /widget`: it is a config write, so the relay re-applies the row and
  `/status` can fail or answer the old flag for a second — the click is held optimistically and the
  next read-back decides, and a cut connection is not treated as a refusal.
- **Why the API is not on the relay.** The relay listens on loopback because it is an upstream
  proxy that forwards the caller's key, and only the Host dials it. The page is a different client:
  it runs wherever the user opened the GUI, so it addresses `/__openrouter-plus/*` relatively and
  the Host mounts those routes on `ctx.webServer` (`kind: 'prefix'`), behind
  `ctx.connection.requestRejection`. Same origin in, no CORS, no port to guess, and a phone on the
  tailnet reaches it the same way the desktop does. A composition without a web server never mounts
  the route, and the relay's copy remains for `curl`.
- Styling: inherit the host theme (`var(--dsw-alias-*)` tokens, `var(--dsw-font-*)`). No global CSS
  file, no `document.body` mutation, no reading other plugins' DOM.
- Every user-visible string goes through the locale namespace.
- **The row extension.** `ctx.slots.inject('settings.models.provider-card', …)` registers a second
  seat, keyed by the *settings namespace* (`{ name: 'settings.models.provider-card', key: 'llm-pi-ai' }`),
  which renders on every saved `llm-pi-ai` provider row (and on the catalog add panel while a dormant
  row exists). It receives `{ provider, configured, keyConfigured }` and nothing else — no setter, no
  draft object — so it cannot touch the form being typed; it reads `GET /targets`
  (`sources`/`created`/`custom`) to learn what the row currently points at and calls
  `POST /routes/attach` / `routes/detach` to move it. It must render **nothing** when the relay is
  unreachable, and it must never call `settings.mutate`: the card holds its own `expectedRevision`,
  so a plugin write while the card is open would make the card's next save fail with
  `settings/conflict`. Re-render hands it a fresh `provider` object each snapshot, so the strip syncs
  from props rather than caching identity. Only the **Route through OpenRouter Plus** switch is offered
  unconditionally: the live-model picker (`GET /models`, `POST /models/add`) renders only while that
  row carries a relay target, so a card that never opted in gains no control from this plugin.
- **The composer chip.** A third seat, `conversation.input.right` (a free `list` slot — "compact
  controls before the composer submit action", `replaceRisk: none`), registered as
  `{ name: 'conversation.input.right', id: 'openrouter-plus-tier', order: 0 }`. It exists because
  `ModelSelection` is `{ provider, model, reasoningEffort? }` and carries no routing field, so a
  per-session preset cannot ride the selection the way effort does. The chip therefore changes
  **nothing** about the selection: it `POST`s `/tier { session, preset }`, the Host expands that
  preset through `PRESET_WIRE` and keeps the choice in memory, and the relay applies it to the
  request's Session on the way upstream. Switching costs one POST, no config write, no provider, no
  model list — and the effort level you picked stays picked because the selection was never touched.
  Its menu carries labels only; the descriptions are on the settings page. It renders nothing unless
  the Session's current provider sits on a `/t/<targetId>/…` mount and never calls
  `settings.mutate`. A fourth **Tools** cell appears only when the Host answered
  `/server-tools`: its pane is multi-select (`Profile default (…)`, `Off`, one toggle per catalog
  tool), disables a tool the route's API does not support, and `POST`s the whole set to
  `/server-tools`. The settings page's **Server tools** tab renders the catalog and each tool's
  schema-driven parameter fields and saves the profile preference through
  `/server-tools/config`.
- **The sidebar spend card.** A fourth seat, `sidebar.footer.action` (a free `list` seat at the
  sidebar's foot, beside Settings), registered as
  `{ name: 'sidebar.footer.action', id: 'openrouter-plus-usage', order: 0 }` — keyed by our own id,
  no owner key. It owns its own chained-`setTimeout` poll of `/status` (never `setInterval`, so a
  slow relay cannot stack probes), skips the fetch while the document is hidden, aborts on unmount,
  and draws **nothing** until three Host facts line up: `usageWidget.enabled === true`,
  `bound === true`, and `metrics.costUsd` present. That gate is why an older Host shows no card
  instead of a confident `$0.00`; the collapsed rail (`wide === false`) draws nothing either, and a
  render crash is swallowed by a boundary that renders nothing *and* logs nothing — the sidebar foot
  is always on screen and is not the place to announce that a card failed.
- **The details dialog.** The card is a single button: `OpenRouter` plus today's spend, and one press
  opens the dialog — it does not unfold in the sidebar. The dialog keeps today / all time above four
  tabs: **Models** (a table of model, input, cache read/write, output, requests and cost, with a
  totals row), **Requests** (the last 50 with model, the response's top-level `provider` as its own
  column, preset, session id + title, status, duration, stream, cost and tokens; each row expands one
  at a time into the raw fields — served model and tier, BYOK, generation id, `usage.cost`, and the
  upstream prompt/completion and server-tool charges), **Presets** (cost by routing outcome) and
  **Sessions** (name + id, requests, tokens and spend per relayed session, from `metrics.bySession`
  with titles resolved through the Host's `sessions` service — ids, not titles, are what the relay
  itself stores). It closes on Escape, on the
  backdrop, and when the relay stops answering rather than freezing a snapshot of a service that is
  gone.
  It is **not** rendered inside the card: the card's slot can be hosted by a shell popover that
  unmounts on the very press that opens the dialog, so the dialog is mounted into a React root of
  its own on `document.body` (`createUsageDialogMount`, cleaned up with the plugin). The card only
  calls `open(usage, t)`; a host that publishes no `react-dom/client` falls back to the inline
  dialog, which is why that older path survives.
- **Payload tolerance is the rule, not an afterthought.** The Host half and the browser half update
  independently, so every cost field is read defensively: an absent `usageWidget` becomes
  `available: false` (the settings page then offers no checkbox) rather than "off"; a missing
  `metrics.costUsd` omits the cost rows instead of printing `$0`; a missing `todayUsd` is rendered
  *not reported*; `normalizeUsageRecent` accepts the cost details under either the wire's snake_case
  (`upstream_inference_cost`) or the camelCase a Host may forward, and a `null` amount stays null.
  BYOK's upstream charge is displayed beside `costUsd`, never added to it.
- Do not replace `conversation.input.model`: it is a `single` seat owned by
  `ui-model-selection` (`replaceRisk: shadows-shipped-ui`), and occupying it means reimplementing the
  two-level provider/model menu, effort levels, search and `/model` parity.

## The terminal outlet

The Host half is front-door neutral: a relay and a control API. The browser half is `client.js`. A
terminal has neither a page nor an `<input>` the plugin can reach, but it does have a **command
registry** — `@deepseek-ai/dsh-commands`, the one seam already wired in `dsh-tui` and in the Web UI.
So the terminal half is a slash command and nothing else: `/openrouter-plus`, with the alias `/oorp`,
two registrations sharing one handler. `lib/tui-command.js` turns one invocation into control calls
and control answers into text; `lib/tui.js` owns the registration.

- **The seam is a service, not an import.** `installTui` asks `ctx.inject(['commands'], …)` when the
  context offers it, so a registry that activates after this row still finds the command, and it
  falls back to a direct `ctx.get('commands')` probe for contexts that do not (tests, embedded
  hosts). No registry means one log line and no registration, which is what keeps a headless Host
  and a bare `cordis.yml` start bootable. `@deepseek-ai/dsh-commands` is not a dependency of this
  package; it is a service that may or may not be present, and the relay must start either way.
- **The origin is resolved, not assumed.** Each process binds `8791` and falls forward, and each
  holds its own in-memory Session table, so a command that assumed `8791` would write a preset into
  whichever process happens to own the port: a switch that does nothing, with nothing in the
  transcript to say so. `lib/control-origin.js` builds its candidate list the way the traffic is
  routed — the loopback origins of the profile's live provider rows' `baseURL`s in row order, then
  the address this process's listener reported, then the configured port and the nine after it when
  `portFallback` is on — and probes each with `GET /__openrouter-plus/health`, which must answer
  `ok: true`, so a 200 from an unrelated server on the port is not mistaken for the plugin. The
  winner is cached for 30 seconds; an unreachable relay invalidates it while a refusal keeps it (the
  argument was wrong, not the address), and the last known origin is reused only so the failure can
  name an address. Reading the rows per resolution rather
  than once at apply time is deliberate: a row can be attached, detached or re-pointed while the
  process keeps running.
- **The write gate grew a second name.** A write used to carry `x-oorp-client: web` and nothing else.
  The guard now keys on the write methods (`POST`, `PUT`, `PATCH`, `DELETE`, so a future write route
  is fenced by construction) and accepts `web` or `tui` (`CONTROL_CLIENTS`), trimming the value and
  comparing it case-insensitively; anything else answers `403` naming the accepted list. The value is
  a guard, not authentication — the listener is loopback-only — and widening it is the only way a
  second front door can write at all. `GET`s stay header-free, because a read has no config path
  behind it. The accepted list and the terminal client's value come from one module
  (`lib/control-client.js`, imported by `index.js`), so those two cannot drift apart; the page's
  literal stays inside its own browser bundle, where the host test that still posts as `web` is what
  pins it.
- **Installed after the relay binds.** Every verb is a call to the control API on the address the
  relay just took, so registering earlier would advertise a door with nothing behind it. `installTui`
  runs from the `started` promise with `ownOrigin` set to the address `relay.start()` reported — the
  fall-forward port when that is what it bound — and its disposer runs with the plugin's `ctx.effect`,
  so a profile reload tears the command down with the row.

The user-facing side — the verb table, which writes are per-Session and which are config writes, and
what two profiles at once mean — is in [`docs/TUI.md`](TUI.md).
