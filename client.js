window.__ModuleLoader__.load({
  id: 'dsh-openrouter-plus',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /*
     * Detaching the details dialog needs a React root of its own (see
     * `createUsageDialogMount`). The host publishes react-dom/client to every plugin, but a
     * host that does not is still usable: the dialog then stays inline in the card, exactly
     * as before, instead of the bundle throwing on import.
     */
    const ReactDOM = (() => {
      try {
        return require('react-dom/client');
      } catch (error) {
        return null;
      }
    })();

    /** Locale namespace owned by this plugin. */
    const NS = 'dsh-openrouter-plus';

    /** Control API served by the relay listener (loopback only). */
    const CONTROL_PREFIX = '/__openrouter-plus';
    const CLIENT_HEADER = 'web';

    /**
     * The control API, addressed relative to this document's own origin.
     *
     * The Host mounts it on the DSH web server (`ctx.webServer`), so the page and
     * the API always share an origin: no loopback port to reach, no CORS, and no
     * difference between a desktop tab and a phone on the tailnet. An absolute
     * loopback URL could only ever be right on the machine that runs the relay,
     * which is exactly the bug this base removes.
     */
    const CONTROL_BASE = '';
    const POLL_INTERVAL_MS = 3000;
    /* Long enough to survive a Host that is busy with a turn. The poll is a background
       refresh, not a request anyone is waiting on, so timing it out at 2.5 s only produced
       a scary "not answering" banner on a Host that was busy, not broken. */
    const STATUS_TIMEOUT_MS = 12000;
    /**
     * How many status polls must fail in a row before the page says so.
     *
     * One slow poll is not evidence of anything: the relay is a loopback HTTP server
     * sharing a process with the model stream, and the warning is alarming enough that it
     * should be true. The last good snapshot stays on screen throughout.
     */
    const CONNECT_FAIL_THRESHOLD = 3;
    const PROBE_TIMEOUT_MS = 900;
    const COPY_FEEDBACK_MS = 1600;
    const NOTICE_MS = 5000;
    const RECENT_LIMIT = 5;

    /*
     * The sidebar spend card polls `/status` itself instead of sharing the settings page's
     * poll: that poll is local to `PageBody`, and turning its status machine into a store
     * two surfaces subscribe to — error state, retry key, origin switch — would be a
     * rewrite of code that works to save one loopback GET. Five seconds is the card's
     * whole freshness budget: money only moves while a request is relayed.
     */
    const USAGE_POLL_INTERVAL_MS = 5000;
    /** The header and response lines share one feed per Session; it follows cost sooner. */
    const SESSION_COST_POLL_INTERVAL_MS = 3000;
    /** The Host retains 50; the details dialog lists everything it sends. */
    const USAGE_RECENT_LIMIT = 50;
    /**
     * How long the settings page keeps an optimistic widget flag while the plugin reloads.
     * A config write restarts the relay listener, so `/status` can answer the old flag for
     * a moment; after this the next answer wins rather than the click.
     */
    const WIDGET_SETTLE_MS = 10000;
    /* A write's answer can be cut by the reload it causes. Wait long enough for the relay to
       be back, then ask again, rather than leave staged checkboxes looking unsaved forever. */
    const FACTS_RETRY_MS = 2000;

    /** One URL for every control call: the prefix, resolved against this page. */
    function controlUrl(pathText) {
      const suffix = String(pathText ?? '');
      if (suffix === '') return CONTROL_PREFIX;
      return suffix.charAt(0) === '/' ? CONTROL_PREFIX + suffix : CONTROL_PREFIX + '/' + suffix;
    }

    /**
     * The adapter family whose Models rows this plugin extends. The Models page
     * dispatches `settings.models.provider-card` with the row's settings namespace as
     * the key, so this constant is both our registration key and our filter.
     */
    const PI_AI_NS = 'llm-pi-ai';

    /**
     * Service-tier presets, in the order the composer and the settings page offer them.
     * A preset is an outcome ("cheapest", "priority"), never a raw wire field: the relay
     * expands it into `service_tier`, `provider.sort` or a model variant, because those
     * three levers have different contracts and only some combinations are defined.
     */
    const PRESET_IDS = Object.freeze([
      'none',
      'standard',
      'fastest',
      'fastest-standard',
      'cheapest',
      'flex',
      'priority',
      'ultra',
      'floor',
    ]);

    /** The two provider kinds one relay target can front. */
    const PROVIDER_OPENROUTER = 'openrouter';
    const PROVIDER_ROUTERPLUS = 'routerplus';
    const PROVIDER_IDS = Object.freeze([PROVIDER_OPENROUTER, PROVIDER_ROUTERPLUS]);

    /** RouterPlus routing presets, in the order the composer and settings offer them. */
    const ROUTERPLUS_PRESET_IDS = Object.freeze(['auto', 'cheapest', 'nofallback', 'strict']);

    /** Largest per-million price cap RouterPlus accepts, inclusive. */
    const ROUTERPLUS_MAX_PRICE_LIMIT = 1_000_000;

    /** The tier vocabulary, so a client paired with a relay that still speaks it maps. */
    const LEGACY_TIER_PRESET = Object.freeze({
      auto: 'none',
      default: 'standard',
      flex: 'flex',
      priority: 'priority',
      fast: 'priority',
      ultrafast: 'ultra',
      scale: 'none',
    });

    /** A tier name as the preset it now means; `null` when nothing is pinned. */
    function presetFromLegacyTier(value) {
      const text = stringValue(value).trim().toLowerCase();
      if (text === '') return null;
      if (PRESET_IDS.includes(text)) return text;
      return LEGACY_TIER_PRESET[text] ?? null;
    }

    /** One provider id, lowercased; the fallback when it is not one this client knows. */
    function normalizeProviderKind(value, fallback = PROVIDER_OPENROUTER) {
      const text = stringValue(value).trim().toLowerCase();
      return PROVIDER_IDS.includes(text) ? text : fallback;
    }

    /** The provider an upstream URL names; custom hosts read as OpenRouter. */
    function detectProviderFromUpstream(value) {
      let url;
      try {
        url = new URL(stringValue(value).trim());
      } catch (error) {
        return PROVIDER_OPENROUTER;
      }
      const host = url.hostname.toLowerCase();
      if (host === 'routerplus.com' || host.endsWith('.routerplus.com')) return PROVIDER_ROUTERPLUS;
      return PROVIDER_OPENROUTER;
    }

    /** A RouterPlus preset id as the vocabulary spells it, or the fallback. */
    function normalizeRouterPlusPreset(value, fallback = 'auto') {
      const text = stringValue(value).trim().toLowerCase();
      return ROUTERPLUS_PRESET_IDS.includes(text) ? text : fallback;
    }

    /** A RouterPlus max-price cap `{ prompt?, completion? }` in USD per million, or null. */
    function normalizeMaxPrice(value) {
      if (!isPlainObject(value)) return null;
      const cap = {};
      let found = false;
      for (const key of ['prompt', 'completion']) {
        if (!hasOwn(value, key)) continue;
        const raw = value[key];
        if (raw === undefined) continue;
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > ROUTERPLUS_MAX_PRICE_LIMIT) return null;
        cap[key] = raw === 0 ? 0 : raw;
        found = true;
      }
      return found ? cap : null;
    }

    /**
     * The precision floors, in menu order. `any` is the behaviour this plugin shipped
     * before the floor existed: it sends no `quantizations` field at all, which is why it
     * is the default and why the chip hides its second half while it is set.
     */
    const PRECISION_FLOORS = Object.freeze(['any', 'no-four-bit', 'eight-bit-up', 'full-width']);

    /** The wire levels each floor admits, in the order the relay materialises `allow`. */
    const PRECISION_WIRE_LEVELS = Object.freeze({
      any: Object.freeze([]),
      'no-four-bit': Object.freeze(['int8', 'fp6', 'fp8', 'mxfp8', 'fp16', 'bf16', 'fp32']),
      'eight-bit-up': Object.freeze(['int8', 'fp8', 'mxfp8', 'fp16', 'bf16', 'fp32']),
      'full-width': Object.freeze(['fp16', 'bf16', 'fp32']),
    });

    /**
     * The popover's panes, after the composer model picker: it opens on `root` — a row
     * of cells stating what the Session runs on — and a cell drills into the one list it
     * names. `tier`, `precision` and `provider` are the drilled panes, in root-cell order.
     */
    const CHIP_PANE_ROOT = 'root';
    const CHIP_PANES = Object.freeze([CHIP_PANE_ROOT, 'tier', 'precision', 'provider', 'tools']);

    /**
     * Whether each floor admits endpoints whose precision nobody declared. Mirrors the
     * relay's own table (`lib/quantization.js` `INCLUDE_UNKNOWN_DEFAULT`): on for the two
     * middle floors, off for `full-width` (which would contradict its own name) and for
     * `any` (which sends no list, so the flag has nothing to append to).
     */
    const PRECISION_UNKNOWN_DEFAULT = Object.freeze({
      any: false,
      'no-four-bit': true,
      'eight-bit-up': true,
      'full-width': false,
    });

    /**
     * What the chip badges while the Host has not (yet) told it a floor. The profile default
     * travels with it because the chip lists that default as a row: a Session can hand its
     * floor back, and the row has to name what it would inherit before the first answer.
     */
    const DEFAULT_PRECISION_CHOICE = Object.freeze({
      floor: 'any',
      includeUnknown: false,
      default: Object.freeze({ floor: 'any', includeUnknown: false }),
      floors: PRECISION_FLOORS,
      inherited: true,
      source: 'default',
    });

    /**
     * The upstream tiers an endpoint row may declare. The words are the preset table's own
     * (`preset.standard` …), because an endpoint's tier is the vocabulary the relay pins:
     * one table, two readers, so a pinned `standard` endpoint and the `Standard` preset
     * cannot drift apart in either language.
     */
    const PROVIDER_TIERS = Object.freeze(['standard', 'flex', 'priority']);

    /**
     * The precisions an endpoint row may declare, in the shorthand its tag wears
     * (`relace/fp4` → `fp4`). Any other value reads as `unknown`, which is a value of its
     * own: an endpoint that declares nothing is not an endpoint that declares fp4.
     */
    const PROVIDER_PRECISIONS = Object.freeze(['fp4', 'fp8', 'mxfp4', 'bf16', 'unknown']);

    /** The one group id whose rows the pane draws quiet rather than as routing candidates. */
    const PROVIDER_GROUP_UNAVAILABLE = 'unavailable';

    /**
     * What the chip holds while the Host has not (yet) listed this model's endpoints. An
     * older Host 404s `/providers`, which is a normal answer: the Provider cell reads
     * `Auto` and the pane keeps the row that clears a pin, so the menu never depends on a
     * route that may not exist yet.
     */
    const EMPTY_PROVIDER_LIST = Object.freeze({
      model: '',
      fetchedAt: null,
      cached: false,
      providers: Object.freeze([]),
      groups: Object.freeze([]),
    });

    /**
     * What a provider row states when nobody has chosen.
     *
     * Every fact is on, because that is what the row already says: precision, price and
     * uptime were not optional before speed existed, and a fact the Host did not report is
     * dropped anyway — so a default that turns speed on costs nothing on a listing read
     * without a key, and a default that turned it off would make the setting look broken
     * for anyone whose relay has seen a request.
     */
    const DEFAULT_PROVIDER_FACTS = Object.freeze({
      precision: true,
      price: true,
      uptime: true,
      throughput: true,
      latency: true,
      percentiles: 'p50',
      sort: 'default',
    });

    /** The facts a row can state, in the order the row prints them and the page lists them. */
    const PROVIDER_FACT_KEYS = ['precision', 'price', 'uptime', 'throughput', 'latency'];

    /**
     * The orders the endpoint list can be read in.
     *
     * `default` is the Host's order (cheapest input first, then output), which is also what a
     * listing without a single speed fact still reads as. Each other id names one fact, and
     * the fact decides its own direction — throughput and uptime best-high, prices and latency
     * best-low — so the menu never asks for a direction it can derive.
     */
    const PROVIDER_SORTS = Object.freeze([
      'default',
      'throughput',
      'latency',
      'uptime',
      'input',
      'output',
      'cacheRead',
    ]);

    /**
     * One `/provider-facts` answer, or the defaults.
     *
     * Absent means on, and only an explicit `false` hides a fact: the config is read at boot
     * and hand-edited as often as it is written, so a partial object has to render as the
     * default row rather than as a row missing whatever the edit forgot.
     */
    function normalizeProviderFacts(raw) {
      if (!isPlainObject(raw)) return { ...DEFAULT_PROVIDER_FACTS };
      const shown = (key) => raw[key] !== false;
      return {
        precision: shown('precision'),
        price: shown('price'),
        uptime: shown('uptime'),
        throughput: shown('throughput'),
        latency: shown('latency'),
        /* Two percentiles of each speed fact, or the median alone. Anything else reads as
           the median: a misspelled value must not blank the row. */
        percentiles: stringValue(raw.percentiles).trim() === 'p50p90' ? 'p50p90' : 'p50',
        /* The order the same list is read in — as tolerant as the flags beside it, so a Host
           that predates the setting answers `default` and the pane keeps its shipped order. */
        sort: normalizeProviderSort(raw.sort),
      };
    }

    /** One sort id, or `default` for anything unrecognised. */
    function normalizeProviderSort(value) {
      const sort = stringValue(value).trim();
      return PROVIDER_SORTS.includes(sort) ? sort : 'default';
    }

    /** The server-tool id shapes the Host accepts. */
    const SERVER_TOOL_ID = /^openrouter:[a-z0-9][a-z0-9_-]{0,63}$/;
    const ROUTERPLUS_SERVER_TOOL_ID = /^(?:tako:search|parallel:(?:search|extract|image_search|place_search|decisions|research))$/;

    /** Whether `value` is a server-tool id for `provider`; an absent provider accepts either. */
    function isServerToolId(value, provider) {
      if (typeof value !== 'string') return false;
      const kind = normalizeProviderKind(provider, '');
      if (kind === PROVIDER_ROUTERPLUS) return ROUTERPLUS_SERVER_TOOL_ID.test(value);
      if (kind === PROVIDER_OPENROUTER) return SERVER_TOOL_ID.test(value);
      return SERVER_TOOL_ID.test(value) || ROUTERPLUS_SERVER_TOOL_ID.test(value);
    }

    /** The API formats the catalog uses, in the order the settings page prints them. */
    const TOOL_API_FORMATS = Object.freeze(['chat-completions', 'responses', 'anthropic-messages']);

    /** The catalog API format a provider row's `api` names, or null when unknown. */
    function toolApiFormatOf(api) {
      const text = stringValue(api).trim().toLowerCase();
      if (text === 'openai-completions' || text === 'chat-completions') return 'chat-completions';
      if (text === 'openai-responses' || text === 'responses') return 'responses';
      if (text === 'anthropic-messages' || text === 'messages') return 'anthropic-messages';
      return null;
    }

    /** Whether a catalog tool can ride a route whose provider row declares `api`. */
    function toolSupportsApi(tool, api) {
      const format = toolApiFormatOf(api);
      if (format === null) return true;
      const formats = isPlainObject(tool) && Array.isArray(tool.supportedApiFormats) ? tool.supportedApiFormats : [];
      if (formats.length === 0) return true;
      return formats.includes(format);
    }

    /** One catalog tool, normalised; null when it is not a usable server tool. */
    function normalizeToolDescriptor(raw, provider) {
      if (!isPlainObject(raw)) return null;
      const id = stringValue(raw.id).trim();
      if (!isServerToolId(id, provider)) return null;
      const formats = Array.isArray(raw.supportedApiFormats)
        ? raw.supportedApiFormats.filter((format) => typeof format === 'string' && TOOL_API_FORMATS.includes(format))
        : [];
      const docsUrl = stringValue(raw.docsUrl).trim();
      return {
        id: id,
        name: stringValue(raw.name).trim() || id,
        summary: stringValue(raw.summary).trim(),
        supportedApiFormats: formats,
        parametersSchema: isPlainObject(raw.parametersSchema) ? raw.parametersSchema : null,
        docsUrl: /^https?:\/\//i.test(docsUrl) ? docsUrl : '',
      };
    }

    /** One `/server-tools` answer, normalised; null when the Host predates the route. */
    function normalizeToolsState(payload, providerFallback) {
      if (!isPlainObject(payload) || payload.ok !== true) return null;
      const fallback = providerFallback === undefined
        ? PROVIDER_OPENROUTER
        : normalizeProviderKind(providerFallback, PROVIDER_OPENROUTER);
      const provider = normalizeProviderKind(payload.provider, fallback);
      const catalog = [];
      const seen = new Set();
      for (const raw of Array.isArray(payload.catalog) ? payload.catalog : []) {
        const tool = normalizeToolDescriptor(raw, provider);
        if (tool === null || seen.has(tool.id)) continue;
        seen.add(tool.id);
        catalog.push(tool);
      }
      const ids = (value) => {
        const out = [];
        for (const raw of Array.isArray(value) ? value : []) {
          const id = stringValue(raw).trim();
          if (isServerToolId(id, provider) && !out.includes(id)) out.push(id);
        }
        return out;
      };
      const parameters = {};
      if (isPlainObject(payload.parameters)) {
        for (const [id, value] of Object.entries(payload.parameters)) {
          if (isServerToolId(id, provider) && isPlainObject(value)) parameters[id] = value;
        }
      }
      const chosen = Array.isArray(payload.chosen) ? ids(payload.chosen) : null;
      const defaults = ids(payload.default);
      const effective = Array.isArray(payload.effective) ? ids(payload.effective) : defaults;
      return {
        provider: provider,
        catalog: catalog,
        default: defaults,
        parameters: parameters,
        chosen: chosen,
        effective: effective,
        inherited: payload.inherited === true || chosen === null,
        fetchedAt: typeof payload.fetchedAt === 'number' ? payload.fetchedAt : null,
        catalogError: stringValue(payload.catalogError).trim(),
      };
    }

    /** The value the Tools cell states: Off, one name, or "first +N". */
    function toolsCellValue(t, state) {
      if (!isPlainObject(state)) return '';
      const effective = Array.isArray(state.effective) ? state.effective : [];
      if (effective.length === 0) return t('tools.cell.off');
      const catalog = Array.isArray(state.catalog) ? state.catalog : [];
      const nameOf = (id) => {
        const tool = catalog.find((candidate) => candidate.id === id);
        return tool === undefined ? id : tool.name;
      };
      const first = nameOf(effective[0]);
      return effective.length === 1
        ? first
        : t('tools.cell.more', { name: first, count: String(effective.length - 1) });
    }

    /** The Tools pane's rows: inherit, Off, then one row per catalog tool. */
    function toolsFacetRows(t, view) {
      const known = isPlainObject(view) ? view : {};
      const catalog = Array.isArray(known.catalog) ? known.catalog : [];
      const defaults = Array.isArray(known.default) ? known.default : [];
      const effective = Array.isArray(known.effective) ? known.effective : [];
      const inherited = known.inherited === true;
      const api = known.api;
      const nameOf = (id) => {
        const tool = catalog.find((candidate) => candidate.id === id);
        return tool === undefined ? id : tool.name;
      };
      const defaultNames = defaults.map(nameOf);
      const defaultSummary = defaultNames.length === 0 ? t('tools.inherit.none') : defaultNames.join(', ');
      const rows = [
        {
          value: '',
          key: 'inherit',
          label: t('tools.inherit', { tools: defaultSummary }),
          hint: '',
          selected: inherited,
        },
        {
          value: '__none__',
          key: 'none',
          label: t('tools.none'),
          hint: '',
          selected: !inherited && effective.length === 0,
        },
      ];
      for (const tool of catalog) {
        const supported = toolSupportsApi(tool, api);
        const hint = supported
          ? tool.summary
          : tool.summary === ''
            ? t('tools.unsupported')
            : tool.summary + ' \u00b7 ' + t('tools.unsupported');
        const selected = effective.includes(tool.id);
        rows.push({
          value: tool.id,
          key: tool.id,
          label: tool.name,
          hint: hint,
          selected: selected,
          /* An unsupported tool cannot be turned on for this route, but one already on
             (from the profile default) can still be turned off for this Session. */
          disabled: !supported && !selected,
        });
      }
      return rows;
    }

    /** The POST body for a Session's tool choice; `null` hands it back to the default. */
    function toolsPostBody(sessionId, tools, provider) {
      const body = { session: sessionId, tools: Array.isArray(tools) ? tools : null };
      const kind = normalizeProviderKind(provider, '');
      if (kind !== '') body.provider = kind;
      return body;
    }

    /** The query string for one `/server-tools` read; provider is omitted when absent. */
    function toolsQuery(sessionId, provider) {
      const parts = [];
      const session = stringValue(sessionId).trim();
      if (session !== '') parts.push('session=' + encodeURIComponent(session));
      const kind = normalizeProviderKind(provider, '');
      if (kind !== '') parts.push('provider=' + kind);
      return parts.length === 0 ? '' : '?' + parts.join('&');
    }

    /** The `/server-tools/config` body: one provider's profile default and parameters. */
    function toolsConfigBody(provider, serverTools) {
      const kind = normalizeProviderKind(provider, PROVIDER_OPENROUTER);
      const source = isPlainObject(serverTools) ? serverTools : {};
      const defaults = [];
      for (const value of Array.isArray(source.default) ? source.default : []) {
        const id = stringValue(value).trim();
        if (isServerToolId(id, kind) && !defaults.includes(id)) defaults.push(id);
      }
      const parameters = {};
      if (isPlainObject(source.parameters)) {
        for (const [id, value] of Object.entries(source.parameters)) {
          if (isServerToolId(id, kind) && isPlainObject(value) && Object.keys(value).length > 0) {
            parameters[id] = value;
          }
        }
      }
      return {
        provider: kind,
        serverTools: { default: defaults, parameters: parameters },
      };
    }

    /** The parameter fields a tool's JSON schema describes, for the settings form. */
    function toolParamFields(schema) {
      if (!isPlainObject(schema) || !isPlainObject(schema.properties)) return [];
      const fields = [];
      for (const [key, raw] of Object.entries(schema.properties)) {
        if (!isPlainObject(raw)) continue;
        const type = Array.isArray(raw.type) ? raw.type.find((entry) => entry !== 'null') : raw.type;
        const enumValues = Array.isArray(raw.enum)
          ? raw.enum.filter((value) => typeof value === 'string' || typeof value === 'number')
          : [];
        let kind = 'string';
        if (enumValues.length > 0) kind = 'enum';
        else if (type === 'boolean') kind = 'boolean';
        else if (type === 'integer' || type === 'number') kind = 'number';
        else if (type === 'array' && isPlainObject(raw.items) && raw.items.type === 'string') kind = 'list';
        else if (type === 'object' || Array.isArray(raw.oneOf) || Array.isArray(raw.anyOf)) kind = 'json';
        fields.push({
          key: key,
          kind: kind,
          options: enumValues.map((value) => String(value)),
          min: typeof raw.minimum === 'number' ? raw.minimum : null,
          max: typeof raw.maximum === 'number' ? raw.maximum : null,
          integer: type === 'integer',
        });
      }
      return fields;
    }

    /** A parameter value as the form's text input shows it. */
    function toolParamText(value) {
      if (value === undefined || value === null) return '';
      if (Array.isArray(value)) return value.join(', ');
      if (typeof value === 'object') return JSON.stringify(value);
      return String(value);
    }

    /** Parse a comma-separated list input. */
    function toolParamList(text) {
      return stringValue(text)
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '');
    }

    /** The profile server-tools draft, normalised. */
    function normalizeServerToolsDraft(raw, provider) {
      const source = isPlainObject(raw) ? raw : {};
      const defaults = [];
      for (const value of Array.isArray(source.default) ? source.default : []) {
        const id = stringValue(value).trim();
        if (isServerToolId(id, provider) && !defaults.includes(id)) defaults.push(id);
      }
      const parameters = {};
      if (isPlainObject(source.parameters)) {
        for (const [id, value] of Object.entries(source.parameters)) {
          if (isServerToolId(id, provider) && isPlainObject(value) && Object.keys(value).length > 0) {
            parameters[id] = value;
          }
        }
      }
      return { default: defaults, parameters: parameters };
    }

    /**
     * Whether two facts objects state the same thing.
     *
     * Both sides are always built by {@link normalizeProviderFacts}, so the key order is the
     * same and a string compare is exact — which is what lets the page answer "did anything
     * change?" instead of "did anyone touch a control?".
     */
    function sameProviderFacts(left, right) {
      return JSON.stringify(normalizeProviderFacts(left)) === JSON.stringify(normalizeProviderFacts(right));
    }

    /**
     * `/provider-facts` bodies, normalised; null when the Host predates the route, which is
     * what keeps the settings page from offering a control that would 404.
     */
    function normalizeProviderFactsPayload(payload) {
      if (!isPlainObject(payload) || payload.ok === false) return null;
      if (!hasOwn(payload, 'providerFacts')) return null;
      return normalizeProviderFacts(payload.providerFacts);
    }

    /**
     * A speed fact's percentiles as the row prints them, or null when the Host reported none.
     *
     * Only p50 and p90 travel: the median is what a row can afford to state, and p90 is the
     * worst case worth pricing — p75 and p99 would be three more numbers in a menu row.
     */
    function percentilePairOf(raw) {
      if (!isPlainObject(raw)) return null;
      const p50 = finiteNumber(raw.p50);
      const p90 = finiteNumber(raw.p90);
      return p50 === null && p90 === null ? null : { p50, p90 };
    }

    /**
     * The model suffix an endpoint list does not depend on. `:floor` and `:nitro` are price
     * levers the relay applies before the request leaves it, so `author/model:floor` lands
     * on the same endpoints as `author/model`; asking per variant would mint one cache row
     * and one fetch per preset the Session ever tried.
     */
    const MODEL_VARIANT_SUFFIXES = Object.freeze([':floor', ':nitro']);

    /**
     * Attaching writes our target table first, which makes the Loader re-apply this
     * plugin and restart the listener, so the HTTP response itself can be cut. These
     * are the gaps used while re-reading the truth; an attach whose target already
     * exists is idempotent, which makes the one retry safe.
     */
    const RECONCILE_DELAYS_MS = Object.freeze([350, 450, 550]);
    const MUTATION_TIMEOUT_MS = 6000;

    /* ------------------------------------------------------------------ dictionaries */

    /** English dictionary (key-set source of truth). */
    const en = {
      'nav': 'OpenRouter Plus',
      'card.title': 'OpenRouter Plus',
      'card.regionAria': 'OpenRouter Plus relay',
      'page.intro': 'A loopback relay for OpenRouter and RouterPlus. The composer chip selects routing for each Session.',
      'provider.kind': 'Provider',
      'provider.kind.openrouter': 'OpenRouter',
      'provider.kind.routerplus': 'RouterPlus',
      'provider.customCaption': 'Endpoint targets',
      'provider.routeMetaRouterplus': '{source} · {count} models',
      'provider.autoRowRouterplus': 'Auto',
      'provider.auto.hint.routerplus': 'Let RouterPlus select a provider.',
      'routerplus.provider.hint': 'Pin a provider or let RouterPlus choose.',
      'routerplus.prompt.none': 'No prompt logging',
      'routerplus.prompt.retained': 'Prompt logging',
      'routerplus.prompt.other': 'Prompt logging: {value}',
      'routerplus.zdr': 'Zero data retention',
      'routerplus.preset.auto': 'Auto',
      'routerplus.preset.auto.desc': 'Let RouterPlus choose.',
      'routerplus.preset.cheapest': 'Cheapest',
      'routerplus.preset.cheapest.desc': 'Prefer the lowest price.',
      'routerplus.preset.nofallback': 'No fallback',
      'routerplus.preset.nofallback.desc': 'Do not use a fallback provider.',
      'routerplus.preset.strict': 'Strict',
      'routerplus.preset.strict.desc': 'Require providers to support the request parameters.',
      'chip.facet.routing': 'Routing',
      'routerplus.price.prompt': 'Prompt USD / million',
      'routerplus.price.completion': 'Completion USD / million',
      'routerplus.price.apply': 'Apply price cap',
      'routerplus.price.clear': 'Clear price cap',
      'routerplus.price.invalid': 'Enter valid non-negative price caps.',
      'routerplus.tools.hint': 'RouterPlus runs these tools server-side when the model calls them.',
      'strip.routerplusPendingHint': 'RouterPlus routing is selected for this provider.',
      'strip.routerplusHint': 'Routed via Router Plus. Select routing in the composer.',

      /* One label per question the page answers. Kept to one line: five tabs share a
         564px column in the Settings modal. */
      'settings.tabsAria': 'OpenRouter Plus settings sections',
      'settings.tab.overview': 'Overview',
      'settings.tab.routing': 'Routing',
      'settings.tab.tools': 'Server tools',
      'settings.tab.endpoints': 'Endpoints',
      'settings.tab.display': 'Provider list',
      'settings.tab.privacy': 'Privacy',

      'common.unknown': 'unknown',
      'common.notAvailable': '—',
      'common.multiplier': '{value}×',
      'common.ms': '{value} ms',
      'common.defaultTier': 'default',
      'common.version': 'v{version}',


      'header.relay': 'Relay',
      'header.upstream': 'Upstream',

      /* The status pill beside the dot. These three keys were missing, so the pill
         rendered its own key name (`status.offline`) instead of a word. */
      'status.online': 'online',
      'status.offline': 'not answering',
      'status.checking': 'checking…',

      'offline.title': 'OpenRouter Plus is not answering',
      'offline.reason': 'Reason: {message}',
      'offline.timeout': 'The control API did not answer within {seconds} s.',
      'offline.noReason': 'no response',
      'offline.retry': 'Retry',
      'offline.hint': 'The Host row is not loaded, or the request was refused. Check the Host log for [openrouter-plus].',

      'error.http': 'HTTP {status}',
      'error.badStatus': 'The relay returned an unexpected status payload.',
      'error.badTargets': 'The relay returned an unexpected provider-routes payload.',
      'error.badRepair': 'The relay returned an unexpected repair result.',
      'error.render': 'The OpenRouter Plus page failed to render; the rest of Settings still works.',

      'mounts.caption': 'Pinned base URLs',
      'mounts.hint': 'The composer chip is the normal control. A route pinned to one of these keeps its preset for every Session on it, and the pin survives a restart.',
      'mounts.column.mount': 'Mount',
      'mounts.column.preset': 'Preset',
      'mounts.column.requests': 'Requests',
      'mounts.column.tokens': 'Tokens',
      'mounts.column.copy': 'Copy base URL',
      'mounts.copy': 'Copy',
      'mounts.copied': 'Copied',
      'mounts.copyFailed': 'Copy failed',
      'mounts.copyAria': 'Copy base URL for {path}',
      'mounts.empty': 'The relay reported no mount routes.',

      'savings.caption': 'Spend impact',
      'savings.requests': 'Total requests',
      'savings.tokens': 'Total tokens',
      'savings.multiplier': 'Effective multiplier',
      'savings.idle': 'No relayed traffic yet; the effective multiplier appears after the first request.',
      'savings.noTokens':
        'Requests have gone through, but the relay could not read token usage; the multiplier needs token counts.',
      'savings.below':
        'Weighted at {multiplier}: flex traffic bills below the list token price, so the relay is saving tokens.',
      'savings.above': 'Weighted at {multiplier}: priority, fast or ultrafast traffic bills above the list token price.',
      'savings.equal': 'Weighted at {multiplier}: traffic is billing at the default rate.',
      'savings.note':
        'Multipliers are relative token prices. The USD figures are what OpenRouter charged for relayed requests, read from each response rather than derived from a price table.',

      'providers.caption': 'Provider routes',
      /* The profile defaults moved to the Routing tab; the routes themselves stay on
         Endpoints, next to the pinned base URLs they belong with. */
      'routing.caption': 'New sessions',
      'routing.hint':
        'OpenRouter defaults for new Sessions; the composer can override them per Session.',
      'providers.explain':
        'Route an OpenRouter or RouterPlus provider through the relay, then select routing in the composer.',
      'providers.loading': 'Loading provider routes…',
      'providers.retry': 'Reload',
      'providers.unavailable': 'Route editing is unavailable: {reason}',
      'providers.unavailableNoReason': 'Route editing is unavailable in this environment.',
      'providers.createdCaption': 'Routes on this relay',
      'providers.createdEmpty': 'No provider route points at this relay yet.',
      'providers.defaultTierCaption': 'Service tier preset for new sessions',
      'providers.defaultTierHint': 'Sessions use this until changed in the composer.',
      'providers.defaultTierAria': 'Service tier preset for new sessions',
      'providers.presetCaption': 'What each preset sends',
      'providers.noticeDefaultTier': 'Saved the preset for new sessions.',
      'providers.defaultPrecisionCaption': 'Precision floor for new sessions',
      'providers.defaultPrecisionHint': 'A session inherits this until it picks its own floor in the composer.',
      'providers.defaultPrecisionAria': 'Precision floor for new sessions',
      'providers.defaultPrecisionUnknown': 'Admit endpoints with unknown precision',
      'providers.defaultPrecisionUnknownHint':
        'Endpoints that declare no precision stay eligible only while this is on. It has nothing to filter when the floor is Any.',
      'providers.noticeDefaultPrecision': 'Saved the precision floor for new sessions.',
      'providers.routeMeta': '{source} · {tier} · {count} models',
      'providers.routeBase': 'Base URL: {url}',
      'providers.remove': 'Remove',
      'providers.removing': 'Removing…',
      'providers.removeAria': 'Remove route {name}',
      'providers.actionFailed': 'Route change failed: {message}',
      'providers.missingReasoning': 'no effort levels \u00b7 {count} models',
      'providers.repair': 'Add effort levels to {count} models',
      'providers.repairing': 'Adding effort levels\u2026',
      'providers.repairAria': 'Add effort levels to the {count} models missing them',
      'providers.reasoningEvidence': 'Effort levels come from the same model declared elsewhere in your config.',
      'providers.reasoningDefault': 'A configured default map applies effort levels to every model.',
      'providers.reasoningNever': 'Adding effort levels is disabled in settings.',
      'providers.noticeRepaired': 'Added effort levels to {count} models.',
      'providers.noticeRepairedUnresolved': 'Models still needing a hand-written map: {count}.',
      'providers.noticeRepairNoop': 'Every shown model already has effort levels.',
      'providers.noticeRepairUnresolved': 'Nothing could be inferred automatically; models needing a hand-written map: {count}.',

      'strip.groupAria': 'OpenRouter Plus routing for {name}',
      'strip.route': 'Route through OpenRouter Plus',
      'strip.routed': 'Routed via OpenRouter Plus',
      'strip.tierAria': 'Service tier for {name}',
      'strip.applying': 'Routing\u2026',
      'strip.detaching': 'Restoring\u2026',
      'strip.tierHint': 'Presets only apply to endpoints that accept OpenAI-style routing fields (OpenRouter itself, and some compatible gateways).',
      'strip.routedHint': 'Requests from this provider go through the relay. The preset is chosen per session from the composer chip.',
      'strip.stalled': 'The relay did not confirm the change; reopen this page to retry.',
      'sync.aria': 'Sync {name} with its live model list',
      'sync.action': 'Sync live models\u2026',
      'sync.reading': 'Reading models\u2026',
      'sync.writing': 'Adding\u2026',
      'sync.panelAria': 'Live models of {name}',
      'sync.filter': 'Filter models',
      'sync.legend': '{count} available \u00b7 {present} already added',
      'sync.already': 'added',
      'sync.willRemove': 'will be removed',
      'sync.selected': '{added} to add \u00b7 {removed} to remove',
      'sync.apply': 'Apply',
      'sync.cancel': 'Cancel',
      'sync.done': 'Applied: {added} added, {removed} removed.',
      'sync.noneSelected': 'Nothing changed: tick a model to add, or untick one to remove.',
      'sync.noMatch': 'No model matches that filter.',
      'sync.hint': 'Lists what the endpoint reports right now, so models published after the bundled catalog appear here. Pick only what you want \u2014 nothing else is added and existing entries are left untouched.',
      'sync.loading': 'Reading the endpoint\u2026',
      'sync.truncated': 'Showing the first {shown} of {total} matches \u2014 narrow the filter.',

      'preset.none': 'No pin',
      'preset.standard': 'Standard',
      'preset.fastest': 'Fastest \u00b7 any price',
      'preset.fastest-standard': 'Fastest \u00b7 standard price',
      'preset.cheapest': 'Cheapest',
      'preset.flex': 'Flex',
      'preset.priority': 'Priority',
      'preset.ultra': 'Ultra',
      'preset.floor': 'Floor',
      'preset.inherit': 'Profile default ({preset})',
      'preset.hint': 'Only this session switches. Other sessions keep their own preset.',
      'preset.none.desc': "OpenRouter's own routing: no tier and no comparator are sent, so nothing is pinned.",
      'preset.standard.desc': 'The standard tier only. Priority endpoints are excluded, so no premium can be charged.',
      'preset.fastest.desc': 'Sorts every eligible endpoint by throughput. On an open-weight model this is nitro; on a closed-weight one it stops short of it, because priority endpoints are opt-in there.',
      'preset.fastest-standard.desc': 'The same throughput race with priority endpoints excluded: the fastest answer at the standard rate.',
      'preset.cheapest.desc': 'Sorts by price. It usually lands on a 4-bit quantised endpoint \u2014 the cheapest and the least accurate.',
      'preset.flex.desc': 'Flex endpoints only, at published flex rates. Not necessarily the cheapest, and a capacity error surfaces instead of falling back to standard.',
      'preset.priority.desc': 'Priority endpoints serve first, then standard. OpenAI calls this Fast mode. The premium is charged only when a priority endpoint actually serves.',
      'preset.ultra.desc': 'ultrafast, then priority, then standard. OpenAI models only, and it needs max_tokens to hold \u2014 without one it silently degrades to priority.',
      'preset.floor.desc': 'The :floor variant: a blind price sort over standard and flex endpoints, with no tier preference.',
      'tier.aria': 'Routing preset for {name}: {tier}',
      'tier.switching': 'Switching preset\u2026',
      'tier.error': 'Could not switch the preset: {message}',

      /* The two-level menu: a root pane stating what the Session runs on, and one list
         behind each cell. A floor is a constraint on which endpoints a preset may land on,
         not a preset, so the two are set side by side. */
      'chip.menuAria': 'Routing options',
      'chip.cellAria': '{label}: {value}',
      'chip.facet.tier': 'Tier',
      'chip.facet.precision': 'Precision',
      'precision.row.any': 'Any',
      'precision.row.any.hint': 'No filter: every endpoint stays eligible.',
      'precision.row.no-four-bit': 'No four-bit',
      'precision.row.eight-bit-up': 'Eight-bit up',
      'precision.row.full-width': 'Full width',
      'precision.wireLevels': 'Admits {levels}',
      'precision.unknownAdmitted': 'Unknown precision is admitted',
      'precision.listAria': 'Precision floor for {name}',
      'precision.inherit': 'Profile default ({floor})',
      /* Bit-width shorthand for the collapsed badge; `any` has none and is not looked up. */
      'precision.short.no-four-bit': '\u22656-bit',
      'precision.short.eight-bit-up': '\u22658-bit',
      'precision.short.full-width': 'FP16+',
      'precision.error': 'Could not set the precision floor: {message}',

      /* The third facet: one OpenRouter endpoint pinned by hand, ahead of and instead of the
         tier and the floor the relay would otherwise choose. While a pin stands, those two
         cells are the endpoint's own, so they go read-only rather than state a choice the
         relay is not going to honour. */
      'chip.facet.provider': 'Provider',
      /* A model id carrying `@preset/<slug>` is routed by that OpenRouter preset: the relay
         writes nothing for it, so all three cells go read-only rather than offer a choice
         that would never be sent. */
      'chip.orPreset.badge': 'Preset',
      'chip.orPreset.value': 'Set by preset',
      'chip.orPreset.hint': 'This model uses the OpenRouter preset \u201c{slug}\u201d, which decides the tier, precision and provider. Nothing chosen here is sent.',
      'settings.tab.tools': 'Server tools',

      /* The fourth facet: OpenRouter server tools the model may call during a request.
         The profile default is a set; the chip toggles the set for one Session. */
      'chip.facet.tools': 'Tools',
      'tools.cell.off': 'Off',
      'tools.cell.more': '{name} +{count}',
      'tools.listAria': 'Server tools for {name}',
      'tools.inherit': 'Profile default ({tools})',
      'tools.inherit.none': 'none',
      'tools.none': 'Off',
      'tools.hint': 'OpenRouter runs these tools server-side. The model decides when to call them; ask it to use the server tool, not DSH search.',
      'tools.unsupported': 'Not supported by this route\u2019s API',
      'tools.error': 'Could not set server tools: {message}',
      'tools.unavailable': 'Server tools are unavailable: {message}',
      'tools.catalogEmpty': 'The upstream catalog lists no server tools.',
      'tools.api.chat-completions': 'Chat Completions',
      'tools.api.responses': 'Responses',
      'tools.api.anthropic-messages': 'Messages',
      'tools.param.default': 'Default',
      'tools.param.invalidJson': 'Invalid JSON for {field}',
      'tools.param.jsonPlaceholder': 'JSON value',
      'tools.param.listPlaceholder': 'Comma-separated',
      'tools.section.caption': 'Server tools',
      'tools.section.hint': 'Server tools for the selected provider. Ticked tools apply to new Sessions; the composer can override them per Session.',
      'tools.defaultCaption': 'Enabled by default',
      'tools.paramsCaption': 'Parameters',
      'tools.save': 'Save server tools',
      'tools.saving': 'Saving\u2026',
      'tools.saved': 'Saved the server tools.',
      'tools.refresh': 'Refresh catalog',
      'tools.refreshing': 'Refreshing\u2026',
      'tools.loading': 'Loading server tools\u2026',
      'tools.catalogError': 'Could not read the server-tools catalog: {message}',
      'tools.noKey': 'No OpenRouter key is available yet. Send one request through the relay or set the provider row\u2019s key.',
      'tools.docs': 'Docs',
      'tools.enabledAria': 'Enable {name} by default',
      'tools.paramAria': '{name} parameter {param}',
      'tools.saveFailed': 'Could not save server tools: {message}',
      'tools.noticeSaved': 'Saved the server tools.',
      'tools.unsaved': 'Unsaved changes',
      'provider.auto': 'Auto',
      'provider.autoRow': 'Auto (OpenRouter routing)',
      'provider.auto.hint': 'No endpoint is pinned: OpenRouter routes this model itself.',
      'provider.listAria': 'Upstream endpoints for {name}',
      'provider.group.unavailable': 'Unavailable',
      /* Dollars per million tokens, and the day's share of successful answers: the two
         numbers that make one endpoint worth pinning over another. The percentage is a bare
         number in English and names itself in the translation, the way a table header does. */
      'provider.price': '${input}/${output} per M',
      'provider.uptime': '{percent}%',
      /* How fast the endpoint answers: time to the first token, and output tokens per
         second. Both are OpenRouter's rolling 30-minute percentiles, and a listing read
         without a key reports neither — so an absent fact is dropped, never printed as 0.
         In the pair form the numbers share a unit, and each is labelled because throughput's
         percentiles run the other way: its p90 is the *slow* tail. */
      'provider.latency': '{ms} ms',
      'provider.throughput': '{tps} tok/s',
      'provider.latencyPair': 'p50 {first} \u00b7 p90 {second} ms',
      'provider.throughputPair': 'p50 {first} \u00b7 p90 {second} tok/s',
      /* One percentile of a pair that was asked for: labelled, because an unlabelled number
         would claim to be the median. There is no dash form — a fact that was not reported
         is dropped, never drawn. */
      'provider.latencyP50': 'p50 {ms} ms',
      'provider.latencyP90': 'p90 {ms} ms',
      'provider.throughputP50': 'p50 {tps} tok/s',
      'provider.throughputP90': 'p90 {tps} tok/s',
      'provider.hint':
        'A pinned endpoint bypasses OpenRouter routing for this Session only; its precision and price are fixed.',
      'provider.empty': 'This Host did not list any endpoint for the model.',
      'provider.search': 'Search endpoints',
      'provider.search.placeholder': 'Search by name or tag\u2026',
      'provider.noMatch': 'No endpoint matches \u201c{query}\u201d.',
      'provider.stale': 'The pinned endpoint is no longer listed for this model.',
      'provider.error': 'Could not pin the endpoint: {message}',
      /* Which facts a provider row states, and how many percentiles of each. Five facts do
         not fit one 220 px menu row, and speed is the pair an operator may not always want,
         so the row's vocabulary is a setting instead of a guess about what fits. */
      'provider.facts.caption': 'Provider list display',
      'provider.facts.unavailable': 'This Host does not report the endpoint display settings.',
      'provider.facts.hint':
        'Which facts an endpoint row states in the composer menu. Speed is OpenRouter\u2019s own rolling 30-minute figure, and it appears only after the relay has seen a request for that model. Applying reloads the relay once, and the cached listings go with it, so speed comes back as each model is used again.',
      'provider.facts.precision': 'Precision',
      'provider.facts.price': 'Price',
      'provider.facts.uptime': 'Uptime',
      'provider.facts.throughput': 'Throughput',
      'provider.facts.latency': 'Latency',
      'provider.facts.percentiles': 'Percentiles',
      'provider.facts.percentiles.hint': 'The median alone, or the median beside the slow tail (p90).',
      'provider.facts.p50': 'Median (p50)',
      'provider.facts.p50p90': 'Median and p90',
      'provider.facts.apply': 'Apply',
      'provider.facts.saving': 'Saving\u2026',
      'provider.facts.saved': 'Saved.',
      'provider.facts.error': 'Could not save the display settings: {message}',
      /* The order the same list reads in. Each id names the fact rather than a direction:
         throughput and uptime read best-high, prices and latency best-low. */
      'provider.facts.sort': 'Sort endpoints by',
      'provider.facts.sort.pending':
        'Sorting appears once the relay restarts on this plugin version: the Host answering this page does not know the setting yet.',
      'provider.facts.sort.hint':
        'Applied inside each group, and only to the rows that report the fact. A listing read without a key reports no speed, so a speed sort reads as the Host\u2019s own order until the relay has seen a request for that model.',
      'provider.sort.default': 'Cheapest first (Host order)',
      'provider.sort.throughput': 'Fastest \u00b7 output tokens/s',
      'provider.sort.latency': 'Lowest latency',
      'provider.sort.uptime': 'Highest uptime',
      'provider.sort.input': 'Cheapest input',
      'provider.sort.output': 'Cheapest output',
      'provider.sort.cacheRead': 'Lowest cache read',

      'recent.caption': 'Recent requests',
      'recent.hint': 'Newest relayed requests first.',
      'recent.column.tier': 'Preset',
      'recent.column.model': 'Model',
      'recent.column.status': 'Status',
      'recent.column.ms': 'Duration',
      'recent.column.tokens': 'Tokens',
      'recent.empty': 'No request has gone through the relay yet.',
      'recent.stream': 'stream',
      'recent.streamTitle': 'Streamed response',
      'recent.bytesTitle': 'No usage reported; {bytes} bytes transferred',

      /* The sidebar spend card and its details dialog. Cost here is money: the billed
         amount each response reported in `usage.cost`. The multiplier above stays a
         weight, so nothing on this surface is derived from a price table. */
      'usage.title': 'OpenRouter',
      'usage.openAria': 'OpenRouter {today}',
      'usage.today': 'Today',
      'usage.total': 'All time',
      'usage.tabsLabel': 'Usage detail sections',
      'usage.tab.models': 'Models',
      'usage.tab.requests': 'Requests',
      'usage.tab.presets': 'Presets',
      'usage.tab.sessions': 'Sessions',
      'usage.dialogTitle': 'OpenRouter usage',
      'usage.close': 'Close',
      'usage.byTier': 'Cost by preset',
      'usage.byTierEmpty': 'No preset has carried a charge in this process yet.',
      'usage.requests': '{count} requests',
      'usage.empty': 'No relayed request reported a model today.',
      'usage.tokensLine': 'Input {input} · Cache {cache} · Output {output}',
      'usage.tokensTitle': 'Input {input} · Cache read {cacheRead} · Cache write {cacheWrite} · Output {output}',
      'usage.column.time': 'Time',
      'usage.column.provider': 'Provider',
      'usage.column.session': 'Session',
      'usage.column.sessionName': 'Name',
      'usage.column.input': 'Input',
      'usage.column.cacheRead': 'Cache read',
      'usage.column.cacheWrite': 'Cache write',
      'usage.column.output': 'Output',
      'usage.column.requests': 'Requests',
      'usage.totalsRow': 'Total',
      'usage.sessionsEmpty': 'No session has been billed in this process yet.',
      'usage.column.cost': 'Cost',
      'usage.column.stream': 'Stream',
      'usage.rowDetailAria': 'Raw fields for the request at {time}',
      'usage.servedAs': 'served {tier}',
      'usage.rawFields': 'Raw OpenRouter fields',
      'usage.servedModel': 'Served model',
      'usage.servedTier': 'Served service tier',
      'usage.byok': 'BYOK',
      'usage.byokNote':
        'With BYOK your own provider key pays the upstream leg: the two amounts below are separate charges, not a sum.',
      'usage.yes': 'yes',
      'usage.no': 'no',
      'usage.costDetails': 'Cost details',
      'usage.costTotal': 'Charged by OpenRouter',
      'usage.costUpstream': 'Billed to your provider key',
      'usage.costPrompt': 'Prompt',
      'usage.costCompletion': 'Completion',
      'usage.costTool': 'Tool',
      'usage.genId': 'Generation id',
      'usage.notReported': 'not reported',
      'usage.usd': '${value}',
      /* A real sub-cent bill: the two-decimal headline must not read as "nothing spent". */
      'usage.usdUnderCent': '< $0.01',
      'usage.toggleSettings': 'Show spend card in the sidebar',
      'usage.toggleHint':
        'A collapsible card at the sidebar foot shows today\'s spend and the models that used it. Turning it on reloads the relay.',
      'usage.toggleFailed': 'Could not change the sidebar card: {message}',

      /* Session header and per-response cost. A base Session shows its own bill plus
         every subagent Session below it; a subagent shows its own subtree. */
      'sessionCost.label': 'Cost',
      'sessionCost.text': 'Cost {amount}',
      'sessionCost.title': 'Session cost {total}',
      'sessionCost.titleWithSubagents':
        'Session cost {total}: {own} this session + {subagents} across {count} subagent {sessions}',
      'sessionCost.subagentOne': 'session',
      'sessionCost.subagentMany': 'sessions',
      'turnCost.label': 'Response cost',
      'turnCost.text': 'Response cost {amount}',
      'turnCost.title': 'Relay-billed cost for this response across {count} model {calls}',
      'turnCost.callOne': 'call',
      'turnCost.callMany': 'calls',
      'turnCost.detailOpenAria': 'Show cost details for this response',
      'turnCost.detailTitle': 'Response cost details',
      'turnCost.detailTotal': 'Total',
      'turnCost.detailRequests': '{count} model {calls}',
      'turnCost.detailTokens': 'Input {input} · Output {output}',
      'turnCost.detailCache': 'Cache read {cacheRead} · Cache write {cacheWrite}',
      'turnCost.detailReasoning': 'Reasoning {reasoning}',
      'turnCost.detailModelsTitle': 'Models used',
      'turnCost.detailModelsEmpty': 'No model calls are mapped to this response.',
      'turnCost.detailCallsTitle': 'Model calls ({count})',
      'turnCost.detailCall': 'Call {index}',
      'turnCost.detailCallMeta': 'Input {input} · Output {output}',
      'turnCost.detailCallCache': 'Cache read {cacheRead} · Cache write {cacheWrite}',
      'turnCost.detailLoading': 'Loading response cost details…',
      'turnCost.detailError': 'Could not load response cost details.',
      'turnCost.detailClose': 'Close',
      'sessionCost.detailOpenAria': 'Show cost breakdown for this session',
      'sessionCost.detailTitle': 'Session cost details',
      'sessionCost.detailTotal': 'Total',
      'sessionCost.detailOwn': 'This session',
      'sessionCost.detailSubagents': 'Subagents ({count})',
      'sessionCost.detailSubagentTitle': 'Subagent sessions',
      'sessionCost.detailSubagentFallback': 'Subagent {id}',
      'sessionCost.detailSubagentsEmpty': 'No billed subagent sessions yet.',
      'sessionCost.detailRowMeta': '{requests} requests · {tokens} tokens',
      'sessionCost.detailNote': 'Billed cost reported by the provider. RouterPlus Pass calls show their inference cost. Tokens are input plus output.',
      'sessionCost.detailClose': 'Close',

      /* The optional OpenRouter `user` field. Some endpoints carry a data policy that
         requires a user identity; without one, every request shares the account-level
         identity upstream, so one blocked end user can block the account. Off by default:
         it is the one field this plugin sends about the person rather than the request. */
      'userTracking.caption': 'User tracking',
      'userTracking.unavailable': 'This Host does not report the user-tracking setting.',
      'userTracking.hint':
        'Some endpoints only serve requests that carry a user identity; OpenRouter folds the value into the hash it sends upstream. Turning this on sends one identifier, for this installation, on every relayed JSON request body.',
      'userTracking.toggle': 'Send a user identifier with every request',
      'userTracking.off':
        'Off: requests carry no identifier, so OpenRouter sees one account-level identity for all of them. A provider block triggered by one request can then affect the whole account.',
      'userTracking.on':
        'On: every relayed JSON request body carries {id} — a stable identifier for this installation, holding no account, session, key or machine name.',
      'userTracking.onPending': 'On: the identifier is being generated, and will ride the next request body.',
      'userTracking.toggleFailed': 'Could not change user tracking: {message}',
    };

    /** Simplified Chinese dictionary, complete against the English key set. */
    const zh = {
      'nav': 'OpenRouter Plus',
      'card.title': 'OpenRouter Plus',
      'card.regionAria': 'OpenRouter Plus 中继',
      'page.intro': '面向 OpenRouter 和 RouterPlus 的本机中继。输入框按钮可为每个会话选择路由。',
      'provider.kind': '提供商',
      'provider.kind.openrouter': 'OpenRouter 提供商',
      'provider.kind.routerplus': 'RouterPlus 提供商',
      'provider.customCaption': '端点目标',
      'provider.routeMetaRouterplus': '{source} · {count} 个模型',
      'provider.autoRowRouterplus': '自动选择',
      'provider.auto.hint.routerplus': '由 RouterPlus 选择提供商。',
      'routerplus.provider.hint': '固定提供商或让 RouterPlus 自动选择。',
      'routerplus.prompt.none': '不记录提示词',
      'routerplus.prompt.retained': '记录提示词',
      'routerplus.prompt.other': '提示词记录：{value}',
      'routerplus.zdr': '零数据保留',
      'routerplus.preset.auto': '自动',
      'routerplus.preset.auto.desc': '由 RouterPlus 自动选择。',
      'routerplus.preset.cheapest': '最低价',
      'routerplus.preset.cheapest.desc': '优先选择最低价格。',
      'routerplus.preset.nofallback': '不回退',
      'routerplus.preset.nofallback.desc': '不使用备用提供商。',
      'routerplus.preset.strict': '严格',
      'routerplus.preset.strict.desc': '要求提供商支持请求参数。',
      'chip.facet.routing': '路由',
      'routerplus.price.prompt': '输入价格美元／百万令牌',
      'routerplus.price.completion': '输出价格美元／百万令牌',
      'routerplus.price.apply': '应用价格上限',
      'routerplus.price.clear': '清除价格上限',
      'routerplus.price.invalid': '请输入有效的非负价格上限。',
      'routerplus.tools.hint': '模型调用时，RouterPlus 在服务端运行这些工具。',
      'strip.routerplusPendingHint': '已为此提供商选择 RouterPlus 路由。',
      'strip.routerplusHint': '已通过 Router Plus 转发。在输入框中选择路由。',

      'settings.tabsAria': 'OpenRouter Plus 设置分区',
      'settings.tab.overview': '概览',
      'settings.tab.routing': '路由',
      'settings.tab.tools': '服务器工具',
      'settings.tab.endpoints': '端点',
      'settings.tab.display': '提供方列表',
      'settings.tab.privacy': '隐私',

      'common.unknown': '未知',
      'common.notAvailable': '—',
      'common.multiplier': '{value}×',
      'common.ms': '{value} ms',
      'common.defaultTier': '默认',
      'common.version': 'v{version}',


      'header.relay': '中继',
      'header.upstream': '上游',

      'status.online': '在线',
      'status.offline': '未响应',
      'status.checking': '检查中…',

      'offline.title': 'OpenRouter Plus 未响应',
      'offline.reason': '原因：{message}',
      'offline.timeout': '控制接口在 {seconds} 秒内未响应。',
      'offline.noReason': '无响应',
      'offline.retry': '重试',
      'offline.hint': 'Host 行未加载，或请求被拒绝。请查看 Host 日志中的 [openrouter-plus]。',

      'error.http': 'HTTP {status}',
      'error.badStatus': '中继返回了无法识别的状态数据。',
      'error.badTargets': '中继返回了无法识别的提供商路由数据。',
      'error.badRepair': '中继返回了无法识别的修复结果。',
      'error.render': 'OpenRouter Plus 页面渲染失败；设置的其余部分不受影响。',

      'mounts.caption': '固定基址',
      'mounts.hint': '输入框中的预设芯片是常用方式。把路由固定到下列基址后，该路由上的每个会话都会使用同一预设，且重启后依然有效。',
      'mounts.column.mount': '挂载点',
      'mounts.column.preset': '预设',
      'mounts.column.requests': '请求数',
      'mounts.column.tokens': 'Token 数',
      'mounts.column.copy': '复制基址',
      'mounts.copy': '复制',
      'mounts.copied': '已复制',
      'mounts.copyFailed': '复制失败',
      'mounts.copyAria': '复制 {path} 的基址',
      'mounts.empty': '中继未报告任何挂载路由。',

      'savings.caption': '费用影响',
      'savings.requests': '总请求数',
      'savings.tokens': '总 Token 数',
      'savings.multiplier': '加权倍率',
      'savings.idle': '尚无中继流量；首个请求后才会显示加权倍率。',
      'savings.noTokens': '已有请求经过中继，但未读到 token 用量；加权倍率需要 token 计数。',
      'savings.below': '加权为 {multiplier}：flex 流量低于标价计费，中继正在节省 token 成本。',
      'savings.above': '加权为 {multiplier}：priority、fast 或 ultrafast 流量高于标价计费。',
      'savings.equal': '加权为 {multiplier}：流量按默认价格计费。',
      'savings.note': '倍率是相对的 token 价格。美元金额是 OpenRouter 对中继请求的实际计费，取自响应本身，而非按价格表推算。',

      'providers.caption': '提供商路由',
      'routing.caption': '新会话',
      'routing.hint': '这是新会话的 OpenRouter 默认值；输入框按钮可按会话覆盖。',
      'providers.explain': '将 OpenRouter 或 RouterPlus 提供商接入中继，然后在输入框中选择路由。',
      'providers.loading': '正在加载提供商路由…',
      'providers.retry': '重新加载',
      'providers.unavailable': '无法编辑路由：{reason}',
      'providers.unavailableNoReason': '当前环境无法编辑路由。',
      'providers.createdCaption': '经由此中继的路由',
      'providers.createdEmpty': '尚无提供商路由指向此中继。',
      'providers.defaultTierCaption': '新会话的服务等级预设',
      'providers.defaultTierHint': '会话使用此设置，直到在输入框中更改。',
      'providers.defaultTierAria': '新会话的服务等级预设',
      'providers.presetCaption': '各预设实际发送什么',
      'providers.noticeDefaultTier': '已保存新会话的预设。',
      'providers.defaultPrecisionCaption': '新会话的精度下限',
      'providers.defaultPrecisionHint': '会话会继承该设置，直到在输入框中选定自己的精度下限。',
      'providers.defaultPrecisionAria': '新会话的精度下限',
      'providers.defaultPrecisionUnknown': '允许未声明精度的端点',
      'providers.defaultPrecisionUnknownHint': '未声明精度的端点仅在此项开启时保留；下限为“不限”时此项不起作用。',
      'providers.noticeDefaultPrecision': '已保存新会话的精度下限。',
      'providers.routeMeta': '{source} · {tier} · {count} 个模型',
      'providers.routeBase': '基址：{url}',
      'providers.remove': '移除',
      'providers.removing': '正在移除…',
      'providers.removeAria': '移除路由 {name}',
      'providers.actionFailed': '路由修改失败：{message}',
      'providers.missingReasoning': '无强度档位 \u00b7 {count} 个模型',
      'providers.repair': '为 {count} 个模型补充强度档位',
      'providers.repairing': '正在补充强度档位\u2026',
      'providers.repairAria': '为缺少强度档位的 {count} 个模型补充强度档位',
      'providers.reasoningEvidence': '强度档位取自配置中其他位置声明的同一模型。',
      'providers.reasoningDefault': '已配置的默认映射会应用到每个模型。',
      'providers.reasoningNever': '设置中已关闭强度档位补充。',
      'providers.noticeRepaired': '已为 {count} 个模型补充强度档位。',
      'providers.noticeRepairedUnresolved': '仍需手写映射的模型：{count} 个。',
      'providers.noticeRepairNoop': '当前显示的模型都已有强度档位。',
      'providers.noticeRepairUnresolved': '无法自动推断；仍需手写映射的模型：{count} 个。',

      'strip.groupAria': '{name} 的 OpenRouter Plus 转发',
      'strip.route': '通过 OpenRouter Plus 转发',
      'strip.routed': '已通过 OpenRouter Plus 转发',
      'strip.tierAria': '{name} 的预设',
      'strip.applying': '正在转发\u2026',
      'strip.detaching': '正在恢复\u2026',
      'strip.tierHint': '预设只对接受 OpenAI 风格路由字段的端点生效（如 OpenRouter 本身及部分兼容网关）。',
      'strip.routedHint': '该提供商已通过中继转发。预设在输入框的预设按钮里按会话选择。',
      'strip.stalled': '中继未确认本次修改；请重新打开此页面后重试。',
      'sync.aria': '{name} 的实时模型列表同步',
      'sync.action': '同步实时模型\u2026',
      'sync.reading': '正在读取模型\u2026',
      'sync.writing': '正在添加\u2026',
      'sync.panelAria': '{name} 的实时模型',
      'sync.filter': '筛选模型',
      'sync.legend': '可用 {count} \u00b7 已添加 {present}',
      'sync.already': '已添加',
      'sync.willRemove': '将被移除',
      'sync.selected': '新增 {added} \u00b7 移除 {removed}',
      'sync.apply': '应用',
      'sync.cancel': '取消',
      'sync.done': '已应用：新增 {added}，移除 {removed}。',
      'sync.noneSelected': '没有改动：勾选以添加，取消勾选以移除。',
      'sync.noMatch': '没有匹配该筛选条件的模型。',
      'sync.hint': '列出端点当前的模型，因此内置目录发布之后新增的模型也会出现。只添加你勾选的模型，其他内容不会被修改。',
      'sync.loading': '正在读取端点\u2026',
      'sync.truncated': '仅显示前 {shown} 个（共 {total} 个）——请缩小筛选范围。',

      'preset.none': '不固定',
      'preset.standard': '标准',
      'preset.fastest': '最快 \u00b7 不限价格',
      'preset.fastest-standard': '最快 \u00b7 标准价格',
      'preset.cheapest': '最便宜',
      'preset.flex': 'Flex',
      'preset.priority': '优先',
      'preset.ultra': '极速',
      'preset.floor': '底价',
      'preset.inherit': '配置默认（{preset}）',
      'preset.hint': '只切换当前会话；其他会话保持各自的预设。',
      'preset.none.desc': '交给 OpenRouter 自身路由：不发送等级，也不发送排序，什么都不固定。',
      'preset.standard.desc': '只用标准等级，优先端点被排除，因此不会产生溢价。',
      'preset.fastest.desc': '按吞吐量给所有可用端点排序。开源权重模型上这就等于 nitro；闭源权重模型的优先端点需要显式选择，所以不会走到那一步。',
      'preset.fastest-standard.desc': '同样的吞吐量排序，但排除优先端点：标准价格下的最快。',
      'preset.cheapest.desc': '按价格排序，通常会落到 4bit 量化端点——最便宜，也最不精确。',
      'preset.flex.desc': '只用 flex 端点，按 flex 价格计费。不一定最便宜，且容量不足会直接报错，不会回退到标准路由。',
      'preset.priority.desc': '优先端点先服务，其余走标准路由（OpenAI 称之为 Fast 模式）。只有优先级端点真正承接时才收溢价。',
      'preset.ultra.desc': 'ultrafast 优先，其次 priority，再退到标准路由。仅 OpenAI 模型可用，且需要 max_tokens；缺失时会静默降级为 priority。',
      'preset.floor.desc': '`:floor` 变体：在标准与 flex 端点之间盲目按价格排序，不区分等级。',
      'tier.aria': '{name} 的路由预设：{tier}',
      'tier.switching': '正在切换预设\u2026',
      'tier.error': '无法切换预设：{message}',

      /* 两层面板：第一层说明当前路由状态，第二层是各自的选项列表。精度下限不是预设，
         而是对预设所能落到哪些端点的约束，所以两者并列设置。 */
      'chip.menuAria': '路由选项',
      'chip.cellAria': '{label}（当前 {value}）',
      'chip.facet.tier': '预设',
      'chip.facet.precision': '精度',
      'precision.row.any': '不限',
      'precision.row.any.hint': '不做筛选：所有端点都可被选中。',
      'precision.row.no-four-bit': '不含四位',
      'precision.row.eight-bit-up': '八位及以上',
      'precision.row.full-width': '全精度',
      'precision.wireLevels': '可用精度：{levels}',
      'precision.unknownAdmitted': '未声明精度的端点同样可用',
      'precision.listAria': '{name} 的精度下限',
      'precision.inherit': '配置默认值（{floor}）',
      /* 收起时徽标里的位宽简写，两种语言都保持技术缩写。 */
      'precision.short.no-four-bit': '\u22656位',
      'precision.short.eight-bit-up': '\u22658位',
      'precision.short.full-width': 'FP16+',
      'precision.error': '无法设置精度下限：{message}',

      /* 第三个分面：手动固定一个 OpenRouter 上游端点，优先于中继本来会选的等级与精度下限。
         固定期间这两项由端点自身决定，因此两个单元格改为只读，而不是显示中继不会采用的选择。 */
      'chip.facet.provider': '提供商',
      /* 模型 ID 带有 `@preset/<slug>` 时由该 OpenRouter 预设决定路由：中继不写入任何字段，
         因此三个单元格都改为只读。 */
      'chip.orPreset.badge': '预设',
      'chip.orPreset.value': '由预设决定',
      'chip.orPreset.hint': '此模型使用 OpenRouter 预设\u201c{slug}\u201d，等级、精度和提供商都由它决定，这里的选择不会被发送。',
      'settings.tab.tools': '服务器工具',

      'chip.facet.tools': '工具',
      'tools.cell.off': '关闭',
      'tools.cell.more': '{name} 等 {count} 项',
      'tools.listAria': '{name} 的服务器工具',
      'tools.inherit': '配置默认值（{tools}）',
      'tools.inherit.none': '无',
      'tools.none': '关闭',
      'tools.hint': '这些工具由 OpenRouter 在服务端运行，模型自行决定何时调用；请要求模型使用服务器工具，而不是 DSH 搜索。',
      'tools.unsupported': '此路由的 API 不支持该工具',
      'tools.error': '无法设置服务器工具：{message}',
      'tools.unavailable': '服务器工具不可用：{message}',
      'tools.catalogEmpty': '上游目录未列出任何服务器工具。',
      'tools.api.chat-completions': '对话补全接口',
      'tools.api.responses': '响应接口',
      'tools.api.anthropic-messages': '消息接口',
      'tools.param.default': '默认',
      'tools.param.invalidJson': '{field} 的 JSON 无效',
      'tools.param.jsonPlaceholder': 'JSON 值',
      'tools.param.listPlaceholder': '用逗号分隔',
      'tools.section.caption': '服务器工具',
      'tools.section.hint': '所选提供商的服务器工具。勾选的工具用于新会话；输入框按钮可按会话覆盖。',
      'tools.defaultCaption': '默认启用',
      'tools.paramsCaption': '参数',
      'tools.save': '保存服务器工具',
      'tools.saving': '正在保存…',
      'tools.saved': '已保存服务器工具。',
      'tools.refresh': '刷新目录',
      'tools.refreshing': '正在刷新…',
      'tools.loading': '正在加载服务器工具…',
      'tools.catalogError': '无法读取服务器工具目录：{message}',
      'tools.noKey': '尚无可用的 OpenRouter 密钥。请先通过中继发送一次请求，或设置提供商行的密钥。',
      'tools.docs': '文档',
      'tools.enabledAria': '默认启用 {name}',
      'tools.paramAria': '{name} 的参数 {param}',
      'tools.saveFailed': '无法保存服务器工具：{message}',
      'tools.noticeSaved': '已保存服务器工具。',
      'tools.unsaved': '有未保存的更改',
      'provider.auto': '自动',
      'provider.autoRow': '自动（OpenRouter 路由）',
      'provider.auto.hint': '没有固定端点：由 OpenRouter 自行路由该模型。',
      'provider.listAria': '{name} 的上游端点',
      'provider.group.unavailable': '不可用',
      'provider.price': '${input}/${output} 每百万 token',
      'provider.uptime': '可用率 {percent}%',
      'provider.latency': '{ms} 毫秒',
      'provider.throughput': '{tps} token/秒',
      'provider.latencyPair': 'p50 {first} \u00b7 p90 {second} 毫秒',
      'provider.throughputPair': 'p50 {first} \u00b7 p90 {second} token/秒',
      'provider.latencyP50': 'p50 {ms} 毫秒',
      'provider.latencyP90': 'p90 {ms} 毫秒',
      'provider.throughputP50': 'p50 {tps} token/秒',
      'provider.throughputP90': 'p90 {tps} token/秒',
      'provider.hint': '固定端点只对当前会话生效，并跳过 OpenRouter 的路由；其精度与价格随之固定。',
      'provider.empty': 'Host 未列出该模型的任何端点。',
      'provider.search': '搜索端点',
      'provider.search.placeholder': '按名称或标签搜索\u2026',
      'provider.noMatch': '没有匹配\u201c{query}\u201d的端点。',
      'provider.stale': '已固定的端点不再出现在该模型的列表中。',
      'provider.error': '无法固定端点：{message}',
      'provider.facts.caption': '提供商列表显示',
      'provider.facts.unavailable': '当前 Host 未提供端点显示设置。',
      'provider.facts.hint':
        '决定编辑器菜单中每个端点行显示哪些信息。速度取自 OpenRouter 自身的 30 分钟滚动统计，并且只在中继见过该模型的请求后出现。应用会重载中继一次，缓存的列表也随之清空，因此速度会在模型再次被使用后重新出现。',
      'provider.facts.precision': '精度',
      'provider.facts.price': '价格',
      'provider.facts.uptime': '可用率',
      'provider.facts.throughput': '吞吐',
      'provider.facts.latency': '延迟',
      'provider.facts.percentiles': '分位数',
      'provider.facts.percentiles.hint': '只显示中位数，或同时显示中位数与较慢的尾部（p90）。',
      'provider.facts.p50': '中位数（p50）',
      'provider.facts.p50p90': '中位数与 p90',
      'provider.facts.apply': '应用',
      'provider.facts.saving': '保存中…',
      'provider.facts.saved': '已保存。',
      'provider.facts.error': '无法保存显示设置：{message}',
      'provider.facts.sort': '端点排序',
      'provider.facts.sort.pending':
        '排序会在中继以该插件版本重启后出现：当前响应页面的 Host 还不认识这个设置。',
      'provider.facts.sort.hint':
        '在每个分组内排序，并且只对报告该指标的端点生效。没有密钥的列表不报告速度，所以按速度排序会等同于 Host 自身的顺序，直到中继见过该模型的请求。',
      'provider.sort.default': '最便宜优先（Host 顺序）',
      'provider.sort.throughput': '最快 \u00b7 输出 token/秒',
      'provider.sort.latency': '延迟最低',
      'provider.sort.uptime': '可用率最高',
      'provider.sort.input': '输入价格最低',
      'provider.sort.output': '输出价格最低',
      'provider.sort.cacheRead': '缓存读取价格最低',

      'recent.caption': '最近请求',
      'recent.hint': '按时间倒序显示最近的中继请求。',
      'recent.column.tier': '预设',
      'recent.column.model': '模型',
      'recent.column.status': '状态',
      'recent.column.ms': '耗时',
      'recent.column.tokens': 'Token 数',
      'recent.empty': '中继尚未转发任何请求。',
      'recent.stream': '流式',
      'recent.streamTitle': '流式响应',
      'recent.bytesTitle': '未读取到用量；已传输 {bytes} 字节',

      'usage.title': 'OpenRouter',
      'usage.openAria': 'OpenRouter {today}',
      'usage.today': '今日',
      'usage.total': '累计',
      'usage.tabsLabel': '用量详情分区',
      'usage.tab.models': '模型',
      'usage.tab.requests': '请求',
      'usage.tab.presets': '预设',
      'usage.tab.sessions': '会话',
      'usage.dialogTitle': 'OpenRouter 用量',
      'usage.close': '关闭',
      'usage.byTier': '按预设计费',
      'usage.byTierEmpty': '本次进程中尚无按预设产生的费用。',
      'usage.requests': '{count} 次请求',
      'usage.empty': '今日尚无报告了模型的请求。',
      'usage.tokensLine': '输入 {input} · 缓存 {cache} · 输出 {output}',
      'usage.tokensTitle': '输入 {input} · 缓存读取 {cacheRead} · 缓存写入 {cacheWrite} · 输出 {output}',
      'usage.column.time': '时间',
      'usage.column.provider': '服务商',
      'usage.column.session': '会话',
      'usage.column.sessionName': '名称',
      'usage.column.input': '输入',
      'usage.column.cacheRead': '缓存读取',
      'usage.column.cacheWrite': '缓存写入',
      'usage.column.output': '输出',
      'usage.column.requests': '请求数',
      'usage.totalsRow': '合计',
      'usage.sessionsEmpty': '本次进程中尚无按会话计费的记录。',
      'usage.column.cost': '费用',
      'usage.column.stream': '流式',
      'usage.rowDetailAria': '{time} 请求的原始字段',
      'usage.servedAs': '实际 {tier}',
      'usage.rawFields': 'OpenRouter 原始字段',
      'usage.servedModel': '实际服务模型',
      'usage.servedTier': '实际服务等级',
      'usage.byok': 'BYOK',
      'usage.byokNote': 'BYOK 时上游那一段由你自己的提供商密钥付费：下面两笔金额是各自的收费，不能相加。',
      'usage.yes': '是',
      'usage.no': '否',
      'usage.costDetails': '费用明细',
      'usage.costTotal': 'OpenRouter 收取',
      'usage.costUpstream': '你的提供商密钥付费',
      'usage.costPrompt': '输入',
      'usage.costCompletion': '输出',
      'usage.costTool': '工具',
      'usage.genId': '生成 ID',
      'usage.notReported': '未报告',
      'usage.usd': '${value}',
      'usage.usdUnderCent': '< $0.01',
      'usage.toggleSettings': '在侧边栏显示费用卡片',
      'usage.toggleHint': '侧边栏底部会显示可折叠的费用卡片，包含今日花费与使用的模型。开启会重新加载中继。',
      'usage.toggleFailed': '无法修改侧边栏卡片：{message}',

      'sessionCost.label': '费用',
      'sessionCost.text': '费用 {amount}',
      'sessionCost.title': '会话费用 {total}',
      'sessionCost.titleWithSubagents': '会话费用 {total}：本会话 {own} + {count} 个子代理会话合计 {subagents}',
      'sessionCost.subagentOne': '个',
      'sessionCost.subagentMany': '个',
      'turnCost.label': '本轮费用',
      'turnCost.text': '本轮费用 {amount}',
      'turnCost.title': '本轮回复经中继计费的费用，共 {count} 次模型调用',
      'turnCost.callOne': '次',
      'turnCost.callMany': '次',
      'turnCost.detailOpenAria': '显示本轮回复的费用明细',
      'turnCost.detailTitle': '回复费用明细',
      'turnCost.detailTotal': '合计',
      'turnCost.detailRequests': '{count} 次模型调用',
      'turnCost.detailTokens': '输入 {input} · 输出 {output}',
      'turnCost.detailCache': '缓存读取 {cacheRead} · 缓存写入 {cacheWrite}',
      'turnCost.detailReasoning': '推理 {reasoning}',
      'turnCost.detailModelsTitle': '使用的模型',
      'turnCost.detailModelsEmpty': '本轮回复尚无已映射的模型调用。',
      'turnCost.detailCallsTitle': '模型调用（{count}）',
      'turnCost.detailCall': '第 {index} 次调用',
      'turnCost.detailCallMeta': '输入 {input} · 输出 {output}',
      'turnCost.detailCallCache': '缓存读取 {cacheRead} · 缓存写入 {cacheWrite}',
      'turnCost.detailLoading': '正在加载回复费用明细…',
      'turnCost.detailError': '无法加载回复费用明细。',
      'turnCost.detailClose': '关闭',
      'sessionCost.detailOpenAria': '显示本会话的费用明细',
      'sessionCost.detailTitle': '会话费用明细',
      'sessionCost.detailTotal': '合计',
      'sessionCost.detailOwn': '本会话',
      'sessionCost.detailSubagents': '子代理（{count}）',
      'sessionCost.detailSubagentTitle': '子代理会话',
      'sessionCost.detailSubagentFallback': '子代理 {id}',
      'sessionCost.detailSubagentsEmpty': '尚无计费的子代理会话。',
      'sessionCost.detailRowMeta': '{requests} 次请求 · {tokens} tokens',
      'sessionCost.detailNote': '费用为服务商报告的实际计费。RouterPlus Pass 调用显示其推理费用。Token 为输入与输出之和。',
      'sessionCost.detailClose': '关闭',

      /* 可选的 OpenRouter `user` 字段。部分端点的数据政策要求请求带有用户身份；没有时，
         所有请求在上游共用一个账户级身份，一个用户被拦截就可能影响整个账户。默认关闭：
         这是本插件唯一一个关于"人"而不是关于"请求"的字段。 */
      'userTracking.caption': '用户标识',
      'userTracking.unavailable': '当前 Host 未提供用户标识设置。',
      'userTracking.hint':
        '部分端点只接受带有用户身份的请求，OpenRouter 会把它并入发往上游的哈希值。开启后，每个经中继的 JSON 请求体都会携带本安装的同一个标识。',
      'userTracking.toggle': '在每个请求中发送用户标识',
      'userTracking.off':
        '关闭：请求不携带标识，OpenRouter 对所有请求只看到一个账户级身份，某次请求触发的提供商封禁可能影响整个账户。',
      'userTracking.on':
        '开启：每个经中继的 JSON 请求体都携带 {id}，这是本安装的稳定标识，不含账户、会话、密钥或机器名。',
      'userTracking.onPending': '开启：标识正在生成，将从下一个请求体开始携带。',
      'userTracking.toggleFailed': '无法修改用户标识设置：{message}',
    };

    /* ------------------------------------------------------------------ helpers */

    function isPlainObject(value) {
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    }

    function hasOwn(object, key) {
      return Object.prototype.hasOwnProperty.call(object, key);
    }

    /** A finite number, or null for anything else (never NaN/Infinity in the UI). */
    function finiteNumber(value) {
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }

    /** A counter value: finite numbers only, defaulting to 0. */
    function countNumber(value) {
      const number = finiteNumber(value);
      return number === null ? 0 : number;
    }

    function stringValue(value) {
      return typeof value === 'string' ? value : '';
    }

    function formatCount(value) {
      const number = finiteNumber(value);
      if (number === null) return '0';
      try {
        return number.toLocaleString();
      } catch (error) {
        return String(number);
      }
    }

    function roundTwo(value) {
      return Math.round(value * 100) / 100;
    }

    function multiplierLabel(t, value) {
      const number = finiteNumber(value);
      if (number === null) return t('common.notAvailable');
      return t('common.multiplier', { value: String(roundTwo(number)) });
    }

    /**
     * A USD amount, or null for anything that is not a finite number.
     *
     * Two decimals keep a money column aligned; up to six keep a per-request cost from
     * rounding away, because OpenRouter bills fractions of a cent. `Intl.NumberFormat`
     * supplies the reader's own grouping and decimal separators.
     */
    function formatUsd(value) {
      const number = finiteNumber(value);
      if (number === null) return null;
      try {
        return new Intl.NumberFormat(undefined, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 6,
        }).format(number);
      } catch (error) {
        return number.toFixed(2);
      }
    }

    /**
     * Money for a row. A missing amount is "not reported", never `$0`: a failed call or a
     * stream aborted before its usage chunk has no billed amount, and zero would be a claim
     * that nothing was spent.
     */
    function usdText(t, value) {
      const amount = formatUsd(value);
      return amount === null ? t('usage.notReported') : t('usage.usd', { value: amount });
    }

    /**
     * A headline amount: two decimals, with the exact figure left for the element's title.
     * A bill read at a glance does not need the six decimals used to reconcile one call; the
     * exact value stays one hover away, and the reconciliation rows still print it.
     */
    function usdHeadline(t, value) {
      const number = finiteNumber(value);
      if (number === null) return t('usage.notReported');
      /* A real sub-cent bill rounds to $0.00 at two decimals, and that would read as
         "nothing was spent". Say "under a cent" instead; the exact figure stays in the
         element's title. */
      if (number > 0 && Math.round(number * 100) === 0) return t('usage.usdUnderCent');
      try {
        return t('usage.usd', {
          value: new Intl.NumberFormat(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          }).format(number),
        });
      } catch (error) {
        return t('usage.usd', { value: number.toFixed(2) });
      }
    }

    /**
     * The Session header chip's text and hover breakdown. Null until the relay has
     * billed a call in this Session tree, so a new conversation draws no `$0.00`.
     */
    function sessionCostSummary(t, usage) {
      if (usage === null || usage === undefined) return null;
      if (usage.total.requests <= 0 && usage.total.costUsd <= 0) return null;
      const totalText = usdText(t, usage.total.costUsd);
      const ownText = usdText(t, usage.own.costUsd);
      const subagentsText = usdText(t, usage.subagents.costUsd);
      const count = usage.subagents.sessions;
      const title = count > 0
        ? t('sessionCost.titleWithSubagents', {
            total: totalText,
            own: ownText,
            subagents: subagentsText,
            count: formatCount(count),
            sessions: count === 1 ? t('sessionCost.subagentOne') : t('sessionCost.subagentMany'),
          })
        : t('sessionCost.title', { total: totalText });
      return {
        label: t('sessionCost.label'),
        amount: totalText,
        text: t('sessionCost.text', { amount: totalText }),
        title: title,
        hasSubagents: count > 0,
      };
    }

    /**
     * One completed response's cost line. A turn with no mapped relayed calls draws
     * nothing instead of claiming it was free.
     */
    function turnCostSummary(t, row) {
      if (row === null || row === undefined) return null;
      if (row.requests <= 0 && row.costUsd <= 0) return null;
      const amount = usdText(t, row.costUsd);
      const count = row.requests;
      return {
        label: t('turnCost.label'),
        amount: amount,
        text: t('turnCost.text', { amount: amount }),
        title: t('turnCost.title', {
          count: formatCount(count),
          calls: count === 1 ? t('turnCost.callOne') : t('turnCost.callMany'),
        }),
      };
    }

    /** The turn number from a TurnTail owner's TurnLocation, or a bare number. */
    function turnNumberOf(value) {
      if (value !== null && typeof value === 'object') return finiteNumber(value.turn);
      return finiteNumber(value);
    }

    /** The cost bucket for the TurnTail owner's turn, or null when none is mapped. */
    function turnCostRow(usage, turnValue) {
      const turn = turnNumberOf(turnValue);
      if (usage === null || usage === undefined || turn === null) return null;
      return usage.turns.find((entry) => entry.turn === turn) ?? null;
    }

    /**
     * A cost bar's width, as a percentage of the leading preset.
     *
     * A real nonzero cost keeps a sliver even when it is dwarfed by the biggest preset;
     * a zero or unreported cost draws nothing, so an empty bucket is not mistaken for a
     * tiny charge.
     */
    function costBarWidth(cost, max) {
      const amount = finiteNumber(cost);
      const ceiling = finiteNumber(max);
      if (amount === null || amount <= 0 || ceiling === null || ceiling <= 0) return 0;
      return Math.max(2, Math.round((amount / ceiling) * 100));
    }

    /** Compact token counts for a one-line summary: 8500000 → "8.5M". */
    function compactTokens(value) {
      const number = finiteNumber(value);
      if (number === null) return '0';
      const magnitude = Math.abs(number);
      if (magnitude < 1000) return formatCount(number);
      const scaled = (divisor, suffix) => {
        const fixed = (number / divisor).toFixed(1);
        return (fixed.slice(-2) === '.0' ? fixed.slice(0, -2) : fixed) + suffix;
      };
      if (magnitude >= 1e9) return scaled(1e9, 'B');
      if (magnitude >= 1e6) return scaled(1e6, 'M');
      return scaled(1e3, 'K');
    }

    /**
     * Fixed HH:MM:SS in local time. `localTime` keeps the settings page's locale-formatted
     * stamp; the details dialog's time column wants the same width on every row instead.
     */
    function clockTime(value) {
      const stamp =
        typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Date.parse(value) : NaN;
      if (!Number.isFinite(stamp)) return '';
      try {
        const date = new Date(stamp);
        if (!Number.isFinite(date.getTime())) return '';
        const pad = (part) => String(part).padStart(2, '0');
        return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
      } catch (error) {
        return '';
      }
    }

    /**
     * A tier bucket's label. Buckets are keyed by the wire tier that was sent, so they use
     * the older vocabulary (`default`, `ultrafast`, `unset`) and are mapped onto the preset
     * labels the rest of this plugin shows; an unknown name stands for itself.
     */
    function usageTierLabel(t, tier) {
      const text = stringValue(tier).trim();
      if (text === '' || text === 'unset') return t('preset.none');
      const preset = presetFromLegacyTier(text);
      return preset === null ? text : t('preset.' + preset);
    }

    function hostOf(value) {
      const text = stringValue(value).trim();
      if (text === '') return '';
      try {
        const parsed = new URL(text);
        return parsed.host !== '' ? parsed.host : text;
      } catch (error) {
        return text;
      }
    }

    function joinURL(originText, pathText) {
      const base = stringValue(originText).replace(/\/+$/, '');
      const suffix = stringValue(pathText);
      if (base === '') return suffix;
      if (suffix === '') return base;
      return suffix.charAt(0) === '/' ? base + suffix : base + '/' + suffix;
    }

    /** Local time-of-day for a recent-request entry, or '' when it cannot be parsed. */
    function localTime(value) {
      if (typeof value !== 'string' && typeof value !== 'number') return '';
      if (value === '') return '';
      try {
        const date = new Date(value);
        if (!Number.isFinite(date.getTime())) return '';
        return date.toLocaleTimeString();
      } catch (error) {
        return '';
      }
    }

    /** Mount table order: cheapest tier first, pass-through last. */
    function compareMounts(left, right) {
      const leftMultiplier = left.multiplier === null ? Number.POSITIVE_INFINITY : left.multiplier;
      const rightMultiplier = right.multiplier === null ? Number.POSITIVE_INFINITY : right.multiplier;
      if (leftMultiplier !== rightMultiplier) {
        return leftMultiplier - rightMultiplier;
      }
      const leftTier = left.tier === null ? '\uFFFF' : left.tier;
      const rightTier = right.tier === null ? '\uFFFF' : right.tier;
      if (leftTier !== rightTier) return leftTier < rightTier ? -1 : 1;
      if (left.path === right.path) return 0;
      return left.path < right.path ? -1 : 1;
    }

    function errorMessage(t, error) {
      if (error && error.name === 'AbortError') {
        return t('offline.timeout', { seconds: String(STATUS_TIMEOUT_MS / 1000) });
      }
      if (error && typeof error.message === 'string' && error.message.trim() !== '') {
        return error.message.trim();
      }
      return t('offline.noReason');
    }

    /**
     * User text for a write whose outcome is unknown. A cut response is not a timeout: the
     * relay may well have applied the write, so the message says so and leaves the next
     * probe to decide — the same posture as the provider-row strip.
     */
    function unknownOutcomeMessage(t, error) {
      if (error && error.name === 'AbortError') return t('strip.stalled');
      return errorMessage(t, error);
    }

    function payloadErrorMessage(payload) {
      if (isPlainObject(payload) && isPlainObject(payload.error)) {
        const message = stringValue(payload.error.message).trim();
        if (message !== '') return message;
      }
      return '';
    }

    function httpError(t, status) {
      return new Error(t('error.http', { status: String(status) }));
    }

    /** A JSON body, or null when the response carried none (a reload can cut it). */
    function readJsonSafe(response) {
      try {
        return response.json();
      } catch (error) {
        return Promise.resolve(null);
      }
    }

    /** Resolve after `ms`, or as soon as `signal` aborts (unmount tears waits down). */
    function sleepUntil(ms, signal) {
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        if (signal === undefined || signal === null) return;
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
    }

    /** A trimmed absolute http(s) URL, or '' when the value is not usable as one. */
    function absoluteHttpURL(value) {
      const text = stringValue(value).trim();
      if (text === '') return '';
      try {
        const parsed = new URL(text);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
        if (parsed.hostname === '') return '';
        return text;
      } catch (error) {
        return '';
      }
    }

    /** The `/targets` source row for one provider route, or null. */
    function providerSourceOf(data, route) {
      if (!isPlainObject(data) || !Array.isArray(data.sources)) return null;
      for (const entry of data.sources) {
        if (isPlainObject(entry) && entry.key === route) return entry;
      }
      return null;
    }

    /**
     * The target this card attached to a provider route, or null. The route link is
     * derived by the relay; matching the source's base URL is the fallback for a
     * payload that predates `route`.
     */
    function relayTargetOf(data, route) {
      if (!isPlainObject(data) || !Array.isArray(data.custom) || route === '') return null;
      for (const entry of data.custom) {
        if (isPlainObject(entry) && entry.id !== '' && entry.route === route) return entry;
      }
      const source = providerSourceOf(data, route);
      if (source === null || source.baseURL === '') return null;
      for (const entry of data.custom) {
        if (isPlainObject(entry) && entry.id !== '' && entry.baseURL === source.baseURL) return entry;
      }
      return null;
    }

    /** The provider kind behind one route: target first, source next, hostname last. */
    function providerKindForRoute(data, route) {
      const target = relayTargetOf(data, route);
      const source = providerSourceOf(data, route);
      const fromTarget = target !== null && isPlainObject(target) ? normalizeProviderKind(target.provider, '') : '';
      if (fromTarget !== '') return fromTarget;
      const fromSource = source !== null ? normalizeProviderKind(source.provider, '') : '';
      if (fromSource !== '') return fromSource;
      const upstream = target !== null && stringValue(target.upstream).trim() !== ''
        ? target.upstream
        : source !== null ? source.baseURL : '';
      return detectProviderFromUpstream(upstream);
    }

    /**
     * A relay-backed route that has no target of ours (a route created by this page),
     * as `{ tier }`, or null. Those rows have nothing to detach: removing the route on
     * the OpenRouter Plus page is the inverse.
     */
    function relayRouteOf(data, route) {
      const source = providerSourceOf(data, route);
      if (source !== null && source.attachedTier !== null) return { tier: source.attachedTier };
      if (isPlainObject(data) && Array.isArray(data.created)) {
        for (const entry of data.created) {
          if (isPlainObject(entry) && entry.name === route) return { tier: entry.tier };
        }
      }
      return null;
    }

    /**
     * `/tier` bodies, normalised: `chosen` is the preset the Session picked (null while
     * it follows the profile default), `preset` what a request will carry, `default` the
     * configured fallback. Null means the Host answered something that is not this API.
     */
    function normalizePresetState(payload) {
      if (!isPlainObject(payload)) return null;
      if (payload.ok === false) return null;
      /* `preset` is the current answer; a relay that still speaks tiers answers `tier`, and a
         client showing "the relay did not confirm" while the change *was* applied is a
         worse failure than reading the older field, so both are accepted. */
      const modern = Object.prototype.hasOwnProperty.call(payload, 'preset');
      if (!modern && !Object.prototype.hasOwnProperty.call(payload, 'tier')) return null;
      const chosen = presetFromLegacyTier(payload.chosen);
      const fallback = presetFromLegacyTier(payload.default) ?? 'none';
      const effective = presetFromLegacyTier(payload.preset ?? payload.tier) ?? 'none';
      return { chosen: chosen, default: fallback, preset: effective };
    }

    /** A precision floor as the vocabulary spells it; anything else reads as `any`. */
    function precisionFloorOf(value) {
      const text = stringValue(value).trim().toLowerCase();
      return PRECISION_FLOORS.includes(text) ? text : 'any';
    }

    /** The relay's unknown-precision default for a floor; see `PRECISION_UNKNOWN_DEFAULT`. */
    function precisionIncludeUnknownDefault(floor) {
      return PRECISION_UNKNOWN_DEFAULT[floor] === true;
    }

    /** `{ floor, includeUnknown }` from a menu row, a payload field or the bare floor id. */
    function normalizePrecisionChoice(raw) {
      const floor = precisionFloorOf(isPlainObject(raw) ? raw.floor : raw);
      const declared = isPlainObject(raw) ? raw.includeUnknown : undefined;
      return {
        floor: floor,
        includeUnknown:
          typeof declared === 'boolean' ? declared : precisionIncludeUnknownDefault(floor),
      };
    }

    /** `allow` is the materialised wire list; `null` for `any`, which is "sends nothing". */
    function normalizePrecisionAllow(value) {
      if (!Array.isArray(value)) return null;
      const levels = value
        .filter((level) => typeof level === 'string' && level.trim() !== '')
        .map((level) => level.trim());
      return levels.length === 0 ? null : levels;
    }

    /** The floors a picker may offer: the Host's list, filtered to the vocabulary, or the shipped four. */
    function precisionFloorList(value) {
      const advertised = Array.isArray(value) ? value : [];
      const floors = [];
      for (const id of advertised) {
        if (typeof id === 'string' && PRECISION_FLOORS.includes(id) && floors.indexOf(id) === -1) {
          floors.push(id);
        }
      }
      return floors.length > 0 ? floors : PRECISION_FLOORS.slice();
    }

    /**
     * `/precision` bodies, normalised: `floor` is the current choice, `includeUnknown`
     * whether endpoints that declare nothing stay eligible, `allow` the wire list the relay
     * would send (`null` on `any`). `default` and `floors` are what the pane's inherit row
     * needs — without them a Session could take the profile floor but never give it back.
     * Null means the Host answered something that is not this API, and the chip then keeps
     * the badge it shipped with instead of breaking.
     */
    function normalizePrecisionState(payload) {
      if (!isPlainObject(payload)) return null;
      if (payload.ok === false) return null;
      if (!isPlainObject(payload.precision)) return null;
      const choice = normalizePrecisionChoice(payload.precision);
      const fallback = isPlainObject(payload.default)
        ? normalizePrecisionChoice(payload.default)
        : DEFAULT_PRECISION_CHOICE.default;
      const floors = precisionFloorList(payload.floors);
      return {
        floor: choice.floor,
        includeUnknown: choice.includeUnknown,
        allow: normalizePrecisionAllow(payload.precision.allow),
        inherited: payload.inherited === true,
        source: payload.source === 'session' ? 'session' : 'default',
        default: fallback,
        floors: floors.includes(fallback.floor) ? floors : [fallback.floor].concat(floors),
      };
    }

    /**
     * The POST body. A floor change carries that floor's own unknown-precision default:
     * the popover has one power switch, not two, so the default is the honest value to
     * send and the read-back settles whatever the profile prefers.
     */
    function precisionPostBody(sessionId, floor) {
      const known = precisionFloorOf(floor);
      return {
        session: sessionId,
        precision: { floor: known, includeUnknown: precisionIncludeUnknownDefault(known) },
      };
    }

    /**
     * The POST body that stops choosing for a Session: `precision: null` hands it back to the
     * profile default. A sibling of {@link precisionPostBody}, because "inherit" is not a
     * fifth floor — it is the absence of one, and the wire says so with `null`.
     */
    function precisionClearBody(sessionId) {
      return { session: sessionId, precision: null };
    }

    /** The collapsed badge's second half; empty for `any`, which keeps the chip as released. */
    function precisionShortLabel(t, floor) {
      const known = precisionFloorOf(floor);
      return known === 'any' ? '' : t('precision.short.' + known);
    }

    /*
     * The provider facet's readers. Everything here is pure: the chip's shape, the menu's
     * rows and the badge text are decided from the payload alone, so a Host that predates
     * the route and a Host that lists forty endpoints take exactly the same code path and
     * differ only in what the list contains.
     */

    /**
     * The model an endpoint list belongs to, without the route variant: `:floor`/`:nitro`
     * are price levers, so every variant of one model asks about the same endpoints. The
     * Host tolerates the suffix too; sending the base id keeps one cache row per model
     * instead of one per preset the Session ever tried.
     */
    function baseModelId(modelKey) {
      const text = stringValue(modelKey).trim();
      const at = text.lastIndexOf(':');
      if (at <= 0) return text;
      const suffix = text.slice(at).toLowerCase();
      return MODEL_VARIANT_SUFFIXES.includes(suffix) ? text.slice(0, at).trim() : text;
    }

    /** An endpoint's tier as the vocabulary spells it; '' when it declares none. */
    function providerTierOf(value) {
      const text = stringValue(value).trim().toLowerCase();
      return PROVIDER_TIERS.includes(text) ? text : '';
    }

    /** An endpoint's precision as its tag spells it; anything unrecognised is `unknown`. */
    function providerPrecisionOf(value) {
      const text = stringValue(value).trim().toLowerCase();
      return PROVIDER_PRECISIONS.includes(text) ? text : 'unknown';
    }

    /** The tier word a cell shows; a row that declared none says so rather than guessing. */
    function providerTierLabel(t, value) {
      const tier = providerTierOf(value);
      return tier === '' ? t('common.notAvailable') : t('preset.' + tier);
    }

    /** `fp4` is a shorthand, not copy, so it is never translated; `unknown` is a word. */
    function providerPrecisionLabel(t, value) {
      const precision = providerPrecisionOf(value);
      return precision === 'unknown' ? t('common.unknown') : precision;
    }

    /** One `/providers` row, normalised; null when it cannot name an endpoint to pin. */
    function normalizeProviderRow(raw) {
      if (!isPlainObject(raw)) return null;
      const tag = stringValue(raw.tag).trim();
      if (tag === '') return null;
      const status = finiteNumber(raw.status);
      return {
        tag,
        /* The tag is the pin, so a row without a display name still has to be readable. */
        name: stringValue(raw.name).trim() || tag,
        tier: providerTierOf(raw.tier),
        precision: providerPrecisionOf(raw.precision),
        inputPrice: finiteNumber(raw.inputPrice),
        outputPrice: finiteNumber(raw.outputPrice),
        cacheReadPrice: finiteNumber(raw.cacheReadPrice),
        discount: finiteNumber(raw.discount),
        contextLength: finiteNumber(raw.contextLength),
        maxCompletionTokens: finiteNumber(raw.maxCompletionTokens),
        uptime1d: finiteNumber(raw.uptime1d),
        uptime5m: finiteNumber(raw.uptime5m),
        uptime30m: finiteNumber(raw.uptime30m),
        /* How fast this endpoint answers, as the Host last read it: time to the first token
           in milliseconds, output tokens per second, each a p50/p90 pair. Null on a listing
           the relay read without a key, which is the ordinary case — absent, never zero. */
        latency: percentilePairOf(raw.latency),
        throughput: percentilePairOf(raw.throughput),
        /* `status` is carried for transparency but never decides anything: it is a health
           code the API leaves unexplained, and on DeepSeek V4.1 Flash the endpoint serving
           a third of the traffic reports `-5`. Availability is the Host's answer, read from
           uptime, and this row trusts it — a client that re-derived it would disagree. */
        status,
        available: raw.available !== false,
        region: stringValue(raw.region).trim() || null,
        /* RouterPlus adds prompt retention and zero-data-retention facts; OpenRouter rows
           leave them null, so the shared reader carries both providers without guessing. */
        promptLogging: stringValue(raw.promptLogging).trim() || null,
        zdr: typeof raw.zdr === 'boolean' ? raw.zdr : null,
        supportedParameters: Array.isArray(raw.supportedParameters)
          ? raw.supportedParameters.filter(
              (name) => typeof name === 'string' && name.trim() !== '',
            )
          : [],
      };
    }

    /**
     * `/providers` bodies, normalised to `{ model, fetchedAt, cached, providers, groups }`.
     * Every refusal — a 404 from a Host that predates the route, the route's own 502, a
     * body that is not this API — reads as the empty list, because the Provider cell then
     * says `Auto` and the pane still holds the row that clears a pin.
     */
    function normalizeProviderList(payload) {
      if (!isPlainObject(payload) || payload.ok === false) return EMPTY_PROVIDER_LIST;
      const providers = (Array.isArray(payload.providers) ? payload.providers : [])
        .map(normalizeProviderRow)
        .filter((row) => row !== null);
      const byTag = new Map(providers.map((row) => [row.tag, row]));
      const seen = new Set();
      const groups = [];
      for (const raw of Array.isArray(payload.groups) ? payload.groups : []) {
        if (!isPlainObject(raw)) continue;
        const tags = [];
        for (const tag of Array.isArray(raw.tags) ? raw.tags : []) {
          const text = stringValue(tag).trim();
          /* One row per tag: the headers are in the Host's display order, and a tag listed
             twice would be a duplicate key in a list React renders by tag. */
          if (text === '' || !byTag.has(text) || seen.has(text)) continue;
          seen.add(text);
          tags.push(text);
        }
        if (tags.length > 0) groups.push({ id: stringValue(raw.id).trim(), tags });
      }
      /* A row no group claimed is still an endpoint a Session could pin: it goes last and
         unheaded rather than disappearing, because a hidden pin is a pin nobody can clear. */
      const loose = [];
      for (const row of providers) {
        if (seen.has(row.tag)) continue;
        seen.add(row.tag);
        loose.push(row.tag);
      }
      if (loose.length > 0) groups.push({ id: '', tags: loose });
      return {
        model: stringValue(payload.model).trim(),
        fetchedAt: finiteNumber(payload.fetchedAt),
        cached: payload.cached === true,
        providers,
        groups,
      };
    }

    /** The pin a Session carries: `{ tag, name, tier, precision }`, or null for none. */
    function normalizeProviderPin(raw) {
      if (!isPlainObject(raw)) return null;
      const tag = stringValue(raw.tag).trim();
      if (tag === '') return null;
      return {
        tag,
        name: stringValue(raw.name).trim() || tag,
        tier: providerTierOf(raw.tier),
        precision: providerPrecisionOf(raw.precision),
      };
    }

    /**
     * `/provider` bodies, normalised: `provider` is the endpoint this Session pins (null for
     * none), `chosen` the tag the Session picked, `model` the id it was pinned for. Null
     * means the Host answered something that is not this API, and the chip then keeps the
     * badge it shipped with — the same posture as a failed `/precision` read.
     */
    function normalizeProviderState(payload) {
      if (!isPlainObject(payload) || payload.ok === false) return null;
      /* The two fields this API is defined by; anything else is another route's body. */
      if (!hasOwn(payload, 'provider') && !hasOwn(payload, 'chosen')) return null;
      const chosen = stringValue(payload.chosen).trim();
      return {
        provider: normalizeProviderPin(payload.provider),
        chosen: chosen === '' ? null : chosen,
        model: stringValue(payload.model).trim() || null,
        available: payload.available !== false,
      };
    }

    /** The list's own row for one tag, or null; a pin is always one of these tags. */
    function providerRowOf(list, tag) {
      const text = stringValue(tag).trim();
      if (text === '') return null;
      const providers = isPlainObject(list) && Array.isArray(list.providers) ? list.providers : [];
      for (const row of providers) {
        if (row.tag === text) return row;
      }
      return null;
    }

    /**
     * A pin as the row it names, so a pending pick can state its endpoint before the Host
     * has answered. A tag the list does not carry is still its own name, which is the only
     * thing known about it and enough to show.
     */
    function providerPinFromList(list, tag) {
      const row = providerRowOf(list, tag);
      if (row !== null) {
        return { tag: row.tag, name: row.name, tier: row.tier, precision: row.precision };
      }
      const text = stringValue(tag).trim();
      return text === '' ? null : { tag: text, name: text, tier: '', precision: 'unknown' };
    }

    /**
     * The pin in force for one model. A pin belongs to the model it was made for — the Host
     * reports the id it was pinned under — so one left over from another model reads as no
     * pin here rather than as an endpoint this model may not even have. A Host that omits
     * the id is trusted: the pin is Session state, and the Session is the truth either way.
     */
    function providerPinForModel(state, modelKey) {
      if (!isPlainObject(state)) return null;
      const pinnedFor = state.model === null || state.model === undefined
        ? ''
        : baseModelId(state.model);
      if (pinnedFor !== '' && pinnedFor !== baseModelId(modelKey)) return null;
      return normalizeProviderPin(state.provider);
    }

    /**
     * `${name} · ${precision}`: the string the Provider cell and the trigger share, so a
     * pinned Session states the same endpoint wherever it is read. Unpinned reads `Auto`,
     * which is this cell's name for "OpenRouter decides".
     */
    function pinnedProviderLabel(t, rawPin) {
      const pin = normalizeProviderPin(rawPin);
      if (pin === null) return t('provider.auto');
      return pin.name + ' \u00b7 ' + providerPrecisionLabel(t, pin.precision);
    }

    /** A group heading; '' for an id this client has no word for, which loses only the header. */
    function providerGroupLabel(t, id) {
      const known = stringValue(id).trim().toLowerCase();
      if (PROVIDER_TIERS.includes(known)) return t('preset.' + known);
      if (known === PROVIDER_GROUP_UNAVAILABLE) return t('provider.group.unavailable');
      return '';
    }

    /**
     * A number as one server-reported row prints it — a price per million tokens, or a
     * percentage — trimmed of the zeros a price never needs. '' when it was not reported,
     * so the caller can drop the fact instead of printing a placeholder for it.
     */
    function numberText(value) {
      const number = finiteNumber(value);
      if (number === null) return '';
      return String(Math.round(number * 10000) / 10000);
    }

    /**
     * A duration or a speed as a row prints it: whole units, never a fraction of one.
     *
     * Rounding happens here rather than in {@link numberText}, which exists for prices: a
     * throughput of `100.99999 tok/s` is a hundred and one, and the eighth decimal of a
     * millisecond count says more about the measurement than about the endpoint.
     */
    function integerText(value) {
      const number = finiteNumber(value);
      return number === null ? '' : String(Math.round(number));
    }

    /**
     * One speed fact — single, or as a p50/p90 pair when the operator asked for both.
     *
     * A missing percentile in the pair form is named rather than dropped: the pair only
     * exists because both were asked for, so `p90 —` says the worst case was not reported,
     * while a silent `930 ms` would read as though the second number had never been wanted.
     */
    function speedText(t, shown, pair, kind) {
      if (!isPlainObject(pair)) return '';
      const p50 = integerText(pair.p50);
      const p90 = integerText(pair.p90);
      if (shown.percentiles !== 'p50p90') {
        if (p50 === '') return '';
        return kind === 'latency'
          ? t('provider.latency', { ms: p50 })
          : t('provider.throughput', { tps: p50 });
      }
      if (p50 === '' && p90 === '') return '';
      /* One half missing is still a fact, and it is labelled rather than dropped or drawn as
         a dash: an unlabelled number would claim to be the median, and a dash reads as zero. */
      if (p50 === '' || p90 === '') {
        const whole = p50 === '' ? p90 : p50;
        const which = p50 === '' ? 'P90' : 'P50';
        return kind === 'latency'
          ? t('provider.latency' + which, { ms: whole })
          : t('provider.throughput' + which, { tps: whole });
      }
      return kind === 'latency'
        ? t('provider.latencyPair', { first: p50, second: p90 })
        : t('provider.throughputPair', { first: p50, second: p90 });
    }

    /**
     * A provider row's second line: what the endpoint is, what it costs, and how fast and how
     * often it answers.
     *
     * A field the Host did not report is dropped rather than printed as a dash — this line is
     * already two facts denser than a preset row's, and a dash reads as zero. Which facts are
     * asked for at all is the operator's setting (`providerFacts`), because five of them do not
     * fit one menu row and speed is the pair nobody always wants to see.
     */
    function providerRowHint(t, row, facts) {
      if (!isPlainObject(row)) return '';
      const shown = normalizeProviderFacts(facts);
      const parts = [];
      if (shown.precision) parts.push(providerPrecisionLabel(t, row.precision));
      if (shown.price) {
        const input = numberText(row.inputPrice);
        const output = numberText(row.outputPrice);
        if (input !== '' && output !== '') {
          parts.push(t('provider.price', { input: input, output: output }));
        }
      }
      if (shown.uptime) {
        const uptime = numberText(row.uptime1d);
        if (uptime !== '') parts.push(t('provider.uptime', { percent: uptime }));
      }
      if (shown.throughput) {
        const throughput = speedText(t, shown, row.throughput, 'throughput');
        if (throughput !== '') parts.push(throughput);
      }
      if (shown.latency) {
        const latency = speedText(t, shown, row.latency, 'latency');
        if (latency !== '') parts.push(latency);
      }
      return parts.join(' \u00b7 ');
    }

    /** A RouterPlus endpoint row's hint: price and prompt retention only. */
    function routerPlusProviderHint(t, row) {
      if (!isPlainObject(row)) return '';
      const parts = [];
      const input = numberText(row.inputPrice);
      const output = numberText(row.outputPrice);
      if (input !== '' && output !== '') {
        parts.push(t('provider.price', { input: input, output: output }));
      }
      const logging = stringValue(row.promptLogging).trim();
      const lower = logging.toLowerCase();
      if (lower === 'none') parts.push(t('routerplus.prompt.none'));
      else if (lower === 'retained') parts.push(t('routerplus.prompt.retained'));
      else if (logging !== '') parts.push(t('routerplus.prompt.other', { value: logging }));
      if (row.zdr === true) parts.push(t('routerplus.zdr'));
      return parts.join(' \u00b7 ');
    }

    /**
     * What one sort reads off a row, and which way it reads it.
     *
     * Throughput and uptime read best-high, the two prices and latency best-low, so the fact
     * carries its own direction rather than asking the menu for a second control. A speed
     * fact sorts on its median and falls back to p90 when only the tail was reported: a row
     * with a tail and no median is still a measured endpoint.
     */
    function providerSortFact(row, sort) {
      if (sort === 'throughput') return { value: pairSpeed(row.throughput), descending: true };
      if (sort === 'latency') return { value: pairSpeed(row.latency), descending: false };
      if (sort === 'uptime') return { value: finiteNumber(row.uptime1d), descending: true };
      if (sort === 'input') return { value: finiteNumber(row.inputPrice), descending: false };
      if (sort === 'output') return { value: finiteNumber(row.outputPrice), descending: false };
      if (sort === 'cacheRead') return { value: finiteNumber(row.cacheReadPrice), descending: false };
      return { value: null, descending: false };
    }

    /** A percentile pair's median, or its tail when the median was not reported. */
    function pairSpeed(pair) {
      if (!isPlainObject(pair)) return null;
      const p50 = finiteNumber(pair.p50);
      return p50 === null ? finiteNumber(pair.p90) : p50;
    }

    /**
     * One group's tags, in the operator's order.
     *
     * `default` leaves the Host's order alone — cheapest input first, then output, then tag.
     * Every other sort puts the rows that do not report the fact last, in *both* directions:
     * a listing read without a key reports no speed at all, so "sort by throughput" then
     * reads exactly as `default` instead of inventing an order out of nulls. Ties keep the
     * Host's order, so two endpoints at the same speed still read cheapest-first.
     */
    function sortProviderTags(tags, byTag, sort) {
      const key = normalizeProviderSort(sort);
      if (key === 'default') return tags;
      const decorated = tags.map((tag, index) => {
        const row = byTag.get(tag);
        const fact = isPlainObject(row)
          ? providerSortFact(row, key)
          : { value: null, descending: false };
        return { tag, index, value: finiteNumber(fact.value), descending: fact.descending === true };
      });
      decorated.sort((left, right) => {
        if (left.value === null || right.value === null) {
          if (left.value === null && right.value === null) return left.index - right.index;
          return left.value === null ? 1 : -1;
        }
        if (left.value !== right.value) {
          return left.descending ? right.value - left.value : left.value - right.value;
        }
        return left.index - right.index;
      });
      return decorated.map((entry) => entry.tag);
    }

    /**
     * Whether an endpoint answers to what was typed into the pane's search box.
     *
     * The name and the tag both match: the tag is what a pin writes, and it is often the only
     * place a region or a quantization is spelled (`deepinfra/fp8/us`).
     */
    function providerMatchesQuery(row, query) {
      const needle = stringValue(query).trim().toLowerCase();
      if (needle === '') return true;
      if (!isPlainObject(row)) return false;
      return (
        stringValue(row.name).toLowerCase().includes(needle) ||
        stringValue(row.tag).toLowerCase().includes(needle)
      );
    }

    /**
     * The Provider pane: the row that clears a pin first, then one list per group the Host
     * declared. A group heading is a row of its own (`header: true`) so the pane stays the
     * one flat list the renderer and the keyboard walk in order; an endpoint OpenRouter
     * reports no uptime is drawn quiet, never dropped — pinning it by hand is
     * the whole point of the facet.
     */
    function providerFacetRows(t, view) {
      const known = isPlainObject(view) ? view : {};
      const providerKind = normalizeProviderKind(known.providerKind, PROVIDER_OPENROUTER);
      const list = isPlainObject(known.providerList) ? known.providerList : null;
      const providers = list !== null && Array.isArray(list.providers) ? list.providers : [];
      const groups = list !== null && Array.isArray(list.groups) ? list.groups : [];
      const pinnedTag = stringValue(known.pinnedTag).trim();
      /* The whole vocabulary at once: which facts a row states, the percentiles of each, and
         the order the rows read in. All three are one preference object, so they are read once
         here and passed down rather than re-normalised per row. */
      const facts = normalizeProviderFacts(known.providerFacts);
      const query = stringValue(known.query).trim();
      const rows = [
        {
          value: '',
          key: 'provider:auto',
          label: providerKind === PROVIDER_ROUTERPLUS ? t('provider.autoRowRouterplus') : t('provider.autoRow'),
          hint: providerKind === PROVIDER_ROUTERPLUS ? t('provider.auto.hint.routerplus') : t('provider.auto.hint'),
          selected: pinnedTag === '',
          header: false,
          kind: 'provider',
          unavailable: false,
        },
      ];
      const emit = (row) => {
        rows.push({
          value: row.tag,
          key: 'provider:' + row.tag,
          label: row.name,
          hint: providerKind === PROVIDER_ROUTERPLUS ? routerPlusProviderHint(t, row) : providerRowHint(t, row, facts),
          selected: row.tag === pinnedTag,
          header: false,
          kind: 'provider',
          unavailable: row.available !== true,
        });
      };
      const byTag = new Map(providers.map((row) => [row.tag, row]));
      const visible = (tag) => providerMatchesQuery(byTag.get(tag), query);
      const placed = new Set();
      for (const group of groups) {
        if (!isPlainObject(group)) continue;
        /* Filtered first, then ordered: a heading with nothing under it is dropped below, so
           a search that empties a group takes its heading with it. */
        const tags = sortProviderTags(
          (Array.isArray(group.tags) ? group.tags : []).filter(
            (tag) => byTag.has(tag) && !placed.has(tag) && visible(tag),
          ),
          byTag,
          facts.sort,
        );
        if (tags.length === 0) continue;
        const label = providerGroupLabel(t, group.id);
        if (label !== '') {
          rows.push({
            value: '',
            key: 'group:' + stringValue(group.id),
            label,
            hint: '',
            selected: false,
            header: true,
            kind: 'provider',
            unavailable: false,
          });
        }
        for (const tag of tags) {
          placed.add(tag);
          emit(byTag.get(tag));
        }
      }
      /* A row no group claimed is still an endpoint a Session could pin, so it is kept and
         ordered like the rest — and filtered, because the search hides rows, never a heading
         that still has one. */
      const loose = sortProviderTags(
        providers
          .map((row) => row.tag)
          .filter((tag) => !placed.has(tag) && byTag.has(tag) && visible(tag)),
        byTag,
        facts.sort,
      );
      for (const tag of loose) {
        placed.add(tag);
        emit(byTag.get(tag));
      }
      return rows;
    }

    /**
     * The one line under the endpoint list: why a pin matters while none is set, that the
     * list is missing while the Host has not listed it, and that a set pin has outlived it.
     */
    function providerPaneHint(t, list, pinnedTag, query, providerKind) {
      const providers = isPlainObject(list) && Array.isArray(list.providers) ? list.providers : [];
      if (providers.length === 0) return t('provider.empty');
      /* A search that matches nothing says so where the list's own note goes: the pane stays
         open with the box still full, so the next keystroke is a narrower search rather than a
         reopened menu. */
      const needle = stringValue(query).trim();
      if (needle !== '' && !providers.some((row) => providerMatchesQuery(row, needle))) {
        return t('provider.noMatch', { query: needle });
      }
      if (stringValue(pinnedTag).trim() !== '' && providerRowOf(list, pinnedTag) === null) {
        return t('provider.stale');
      }
      return normalizeProviderKind(providerKind, PROVIDER_OPENROUTER) === PROVIDER_ROUTERPLUS
        ? t('routerplus.provider.hint')
        : t('provider.hint');
    }

    /** A RouterPlus provider pin `{ tag, name }`, or null when nothing is pinned. */
    function normalizeRouterPlusPin(raw) {
      if (!isPlainObject(raw)) return null;
      const tag = stringValue(raw.tag).trim();
      if (tag === '') return null;
      return { tag: tag, name: stringValue(raw.name).trim() || tag };
    }

    /** The RouterPlus preset table `/targets` carries, with built-in defaults when absent. */
    function normalizeRouterPlusDefaults(value) {
      const raw = isPlainObject(value) ? value : {};
      const advertised = Array.isArray(raw.presets) ? raw.presets : [];
      const presets = [];
      for (const id of advertised) {
        if (typeof id === 'string' && ROUTERPLUS_PRESET_IDS.includes(id) && !presets.includes(id)) presets.push(id);
      }
      const known = presets.length > 0 ? presets : ROUTERPLUS_PRESET_IDS.slice();
      const fallback = normalizeRouterPlusPreset(raw.default, 'auto');
      return {
        presets: known,
        default: known.includes(fallback) ? fallback : known[0],
        maxPrice: normalizeMaxPrice(raw.maxPrice),
      };
    }

    /** The two provider preference tables `/targets` carries, with defaults when absent. */
    function normalizeProviderDefaults(value) {
      const raw = isPlainObject(value) ? value : {};
      return {
        openrouter: normalizePresetTable(raw.openrouter),
        routerplus: normalizeRouterPlusDefaults(raw.routerplus),
      };
    }

    /**
     * `/routerplus/routing` bodies, normalised. Null means the Host answered something that
     * is not this API; the chip then keeps its Auto fallback instead of breaking.
     */
    function normalizeRouterPlusRoutingState(payload) {
      if (!isPlainObject(payload) || payload.ok === false) return null;
      if (
        payload.provider !== PROVIDER_ROUTERPLUS &&
        !hasOwn(payload, 'preset') &&
        !hasOwn(payload, 'chosen')
      ) {
        return null;
      }
      const advertised = Array.isArray(payload.presets) ? payload.presets : [];
      const presets = [];
      for (const id of advertised) {
        if (typeof id === 'string' && ROUTERPLUS_PRESET_IDS.includes(id) && !presets.includes(id)) presets.push(id);
      }
      const known = presets.length > 0 ? presets : ROUTERPLUS_PRESET_IDS.slice();
      const defaultsRaw = isPlainObject(payload.default) ? payload.default : {};
      const defaultPreset = normalizeRouterPlusPreset(defaultsRaw.preset, 'auto');
      const chosenRaw = isPlainObject(payload.chosen) ? payload.chosen : null;
      const chosenText = chosenRaw !== null && hasOwn(chosenRaw, 'preset')
        ? stringValue(chosenRaw.preset).trim().toLowerCase()
        : '';
      const chosenPreset = ROUTERPLUS_PRESET_IDS.includes(chosenText) ? chosenText : '';
      const list = normalizeProviderList(payload);
      return {
        provider: PROVIDER_ROUTERPLUS,
        model: stringValue(payload.model).trim(),
        preset: normalizeRouterPlusPreset(payload.preset, 'auto'),
        chosenPreset: chosenPreset,
        chosen: chosenRaw === null
          ? null
          : {
              preset: chosenPreset === '' ? null : chosenPreset,
              pin: normalizeRouterPlusPin(chosenRaw.pin),
              maxPrice: hasOwn(chosenRaw, 'maxPrice') ? normalizeMaxPrice(chosenRaw.maxPrice) : null,
            },
        default: {
          preset: known.includes(defaultPreset) ? defaultPreset : known[0],
          maxPrice: normalizeMaxPrice(defaultsRaw.maxPrice),
        },
        presets: known,
        pin: normalizeRouterPlusPin(payload.pin),
        maxPrice: normalizeMaxPrice(payload.maxPrice),
        providers: list.providers,
        groups: list.groups,
        providersError: stringValue(payload.providersError).trim(),
      };
    }

    /** The `/routerplus/routing` POST body: the session, model and any named field. */
    function routerPlusRoutingBody(sessionId, model, patch) {
      const body = { session: sessionId };
      const id = stringValue(model).trim();
      if (id !== '') body.model = id;
      const change = isPlainObject(patch) ? patch : {};
      if (hasOwn(change, 'preset')) {
        body.preset = change.preset === null || change.preset === ''
          ? null
          : normalizeRouterPlusPreset(change.preset, 'auto');
      }
      if (hasOwn(change, 'pin')) {
        const rawPin = change.pin;
        if (rawPin === null || rawPin === '') body.pin = null;
        else if (isPlainObject(rawPin)) body.pin = stringValue(rawPin.tag).trim() || null;
        else body.pin = stringValue(rawPin).trim() || null;
      }
      if (hasOwn(change, 'maxPrice')) {
        body.maxPrice = change.maxPrice === null ? null : normalizeMaxPrice(change.maxPrice);
      }
      return body;
    }

    /** Parse the two price-cap inputs; `{ ok, maxPrice }` with null meaning no cap. */
    function parseMaxPriceInputs(promptText, completionText) {
      const cap = {};
      for (const [key, raw] of [['prompt', promptText], ['completion', completionText]]) {
        const text = stringValue(raw).trim();
        if (text === '') continue;
        const number = Number(text);
        if (!Number.isFinite(number) || number < 0 || number > ROUTERPLUS_MAX_PRICE_LIMIT) {
          return { ok: false, maxPrice: null };
        }
        cap[key] = number === 0 ? 0 : number;
      }
      return { ok: true, maxPrice: Object.keys(cap).length === 0 ? null : cap };
    }

    /** The RouterPlus Routing pane: profile default, then the advertised presets. */
    function routerPlusRoutingRows(t, view) {
      const known = isPlainObject(view) ? view : {};
      const defaultPreset = normalizeRouterPlusPreset(known.defaultPreset, 'auto');
      const chosen = normalizeRouterPlusPreset(known.chosenPreset, '');
      const advertised = Array.isArray(known.presets) ? known.presets : [];
      const presets = [];
      for (const id of advertised) {
        if (typeof id === 'string' && ROUTERPLUS_PRESET_IDS.includes(id) && !presets.includes(id)) presets.push(id);
      }
      const list = presets.length > 0 ? presets : ROUTERPLUS_PRESET_IDS.slice();
      return [
        {
          value: '',
          key: 'inherit',
          label: t('preset.inherit', { preset: t('routerplus.preset.' + defaultPreset) }),
          hint: '',
          selected: chosen === '',
        },
      ].concat(
        list.map((id) => ({
          value: id,
          key: id,
          label: t('routerplus.preset.' + id),
          hint: t('routerplus.preset.' + id + '.desc'),
          selected: chosen === id,
        })),
      );
    }

    /** The RouterPlus root cells: Routing, Provider and (when available) Tools. */
    function routerPlusRootCells(t, view) {
      const known = isPlainObject(view) ? view : {};
      const presetLabel = typeof known.presetLabel === 'function' ? known.presetLabel : (id) => String(id);
      const routingLabel = t('chip.facet.routing');
      const providerLabel = t('chip.facet.provider');
      const toolsLabel = t('chip.facet.tools');
      const routingValue = known.switchingPreset === true
        ? t('tier.switching')
        : presetLabel(normalizeRouterPlusPreset(known.activePreset, 'auto'));
      const pin = normalizeRouterPlusPin(known.pin);
      const providerValue = pin === null ? t('provider.auto') : pin.name;
      const cells = [
        {
          facet: 'routing',
          label: routingLabel,
          value: routingValue,
          disabled: false,
          ariaLabel: t('chip.cellAria', { label: routingLabel, value: routingValue }),
        },
        {
          facet: 'provider',
          label: providerLabel,
          value: providerValue,
          disabled: false,
          ariaLabel: t('chip.cellAria', { label: providerLabel, value: providerValue }),
        },
      ];
      if (isPlainObject(known.tools)) {
        const toolsValue = toolsCellValue(t, known.tools);
        cells.push({
          facet: 'tools',
          label: toolsLabel,
          value: toolsValue,
          disabled: false,
          ariaLabel: t('chip.cellAria', { label: toolsLabel, value: toolsValue }),
        });
      }
      return cells;
    }

    /** `<preset label>` plus the pinned RouterPlus provider name when one is set. */
    function routerPlusBadgeParts(t, presetLabel, pin) {
      const normalized = normalizeRouterPlusPin(pin);
      return {
        label: presetLabel,
        precision: normalized === null ? '' : '\u00b7 ' + normalized.name,
      };
    }

    /**
     * How long this page may reuse one model's endpoint list.
     *
     * Matches the Host's own window, because the speed facts on a row are the reason the
     * cache can no longer be permanent: the first request for a model is what fills them in,
     * so a page-lifetime entry would keep showing the keyless list — price and uptime, no
     * speed — for the rest of the session. Ten minutes is when the Host re-reads an anonymous
     * listing; an authenticated one is kept for thirty, so this is the shorter of the two.
     *
     * This window only decides what a *mount* paints without asking: the provider pane
     * re-reads on every open (see `refreshProviderPane`), because the effect that fills the
     * list does not run again while the page lives, and a page open since before the model's
     * first request would otherwise show that first keyless answer for the rest of the day.
     */
    const PROVIDER_LIST_CACHE_MS = 10 * 60 * 1000;

    /** How many models keep a list here; enough for a session's worth of switching. */
    const PROVIDER_LIST_CACHE_LIMIT = 8;

    /**
     * The endpoint list per model, briefly. The composer remounts the chip on every provider
     * and Session switch, so a menu reopened ten times must not mean ten lists. It is keyed by
     * origin as well as model: a rebind puts the page in front of a different Host, whose list
     * is not this one's. A refusal is deliberately not cached, so a Host upgraded (or an
     * upstream that came back) mid-page is picked up on the next mount instead of never.
     */
    const providerListCache = new Map();

    /** One cached list, or null when it is absent or past the window above. */
    function cachedProviderList(key) {
      const entry = providerListCache.get(key);
      if (entry === undefined) return null;
      if (Date.now() - entry.at >= PROVIDER_LIST_CACHE_MS) {
        providerListCache.delete(key);
        return null;
      }
      return entry.list;
    }

    /** Keep one list, oldest-first out past the cap: each is tens of kilobytes. */
    function rememberProviderList(key, list) {
      providerListCache.set(key, { at: Date.now(), list: list });
      if (providerListCache.size > PROVIDER_LIST_CACHE_LIMIT) {
        const ordered = [...providerListCache.entries()].sort((a, b) => a[1].at - b[1].at);
        for (const [key] of ordered.slice(0, providerListCache.size - PROVIDER_LIST_CACHE_LIMIT)) {
          providerListCache.delete(key);
        }
      }
    }

    /**
     * One `/providers` read for a model: the normalised list, or null when the Host did not
     * answer it — a Host that predates the route answers 404, the route itself answers 502,
     * and a cut or aborted body is no answer either. Null rather than the empty list, because
     * the two cases differ for the caller: an empty list is a model with nothing to list,
     * while no answer must leave the rows already on screen alone.
     */
    async function readProviderList(origin, model, signal) {
      try {
        const response = await fetch(
          origin + CONTROL_PREFIX + '/providers?model=' + encodeURIComponent(model),
          {
            method: 'GET',
            mode: 'cors',
            cache: 'no-store',
            headers: { accept: 'application/json' },
            signal,
          },
        );
        if (!response.ok) return null;
        const payload = await readJsonSafe(response);
        if (!isPlainObject(payload) || payload.ok === false) return null;
        return normalizeProviderList(payload);
      } catch (error) {
        /* No answer is not an error state here: the caller keeps the list it has. */
        return null;
      }
    }

    /**
     * What one listing answer should replace the rows with — or null to keep what is on screen.
     *
     * An empty answer is not "this model has no endpoints". The Host caches a *failed* upstream
     * read as an empty listing for its own row TTL and answers it `200` with no `error`, so on
     * the wire a broken upstream and an empty model are the same body. Over rows we already
     * hold, that body is therefore no answer: blanking a working menu for a transient outage is
     * the failure this read exists to avoid, and the rows it would erase are still true. With
     * nothing on screen the empty answer is the only truth available, and it is taken.
     */
    function nextProviderList(current, incoming) {
      if (incoming === null) return null;
      const held = isPlainObject(current) && Array.isArray(current.providers) ? current.providers.length : 0;
      const arrived = isPlainObject(incoming) && Array.isArray(incoming.providers) ? incoming.providers.length : 0;
      if (arrived === 0 && held > 0) return null;
      return incoming;
    }

    /** `<preset label> · <precision short label>`, or the preset label alone for `any`. */
    function chipBadgeLabel(t, presetLabel, precision, provider) {
      const parts = chipBadgeParts(t, presetLabel, precision, provider);
      return parts.precision === '' ? parts.label : parts.label + ' ' + parts.precision;
    }

    /**
     * The OpenRouter preset a model id names (`google/x@preset/setu-flex` or the bare
     * `@preset/setu-flex`), or '' when it names none. The same rule the relay applies, so
     * the chip goes read-only for exactly the requests the relay leaves alone.
     */
    function openRouterPresetSlug(model) {
      if (typeof model !== 'string') return '';
      const match = /@preset\/([^\s:@]+)/i.exec(model);
      return match === null ? '' : match[1];
    }

    /**
     * The two halves of the collapsed trigger, kept apart so the renderer can paint the floor in
     * the caption tone without re-parsing it out of a joined string: `Standard  ≥8-bit`, the way
     * the model seat prints "model  effort". `any` yields no precision half at all, so an
     * unconfigured chip still reads exactly as the preset label alone.
     *
     * A pinned endpoint replaces both halves: the Session is going to run on one endpoint and
     * nothing else, so the badge names it (`Relace · fp4`) instead of the tier and floor it
     * would otherwise have chosen. Only the pinned form carries a separator, which is how the
     * released chip stays byte-for-byte the string it shipped with.
     */
    function chipBadgeParts(t, presetLabel, precision, provider, orPreset) {
      /* An OpenRouter preset outranks even a pin: the relay stands aside for it entirely. */
      if (typeof orPreset === 'string' && orPreset !== '') {
        return { label: t('chip.orPreset.badge'), precision: '\u00b7 ' + orPreset };
      }
      const pin = normalizeProviderPin(provider);
      if (pin !== null) {
        return {
          label: pin.name,
          precision: '\u00b7 ' + providerPrecisionLabel(t, pin.precision),
        };
      }
      return {
        label: presetLabel,
        precision: precisionShortLabel(t, isPlainObject(precision) ? precision.floor : 'any'),
      };
    }

    /**
     * One drilled pane's rows: the preset list, the floor list, or the endpoint list. A pane
     * is one listbox of options either way, which is why the three share a renderer and a row
     * component; the endpoint pane adds heading rows, which are labels rather than options.
     */
    function chipFacetRows(t, facet, view) {
      if (facet === 'tools') return toolsFacetRows(t, view);
      if (facet === 'provider') return providerFacetRows(t, view);
      if (facet === 'precision') {
        /* The inherit row mirrors Tier's: it stops choosing for this Session and names the
           floor it would take from the profile. Without it a Session that once picked a floor
           could never hand itself back — which was invisible while the profile default was
           always `any` and `Any` meant the same thing. */
        const chosen = stringValue(view.chosenPrecision).trim();
        const profileFloor = precisionFloorOf(view.profileDefaultFloor);
        const floors = Array.isArray(view.precisionFloors) ? view.precisionFloors : PRECISION_FLOORS;
        return [
          {
            value: '',
            key: 'inherit',
            label: t('precision.inherit', { floor: t('precision.row.' + profileFloor) }),
            hint: '',
            selected: chosen === '',
          },
        ].concat(
          floors.map((floor) => ({
            value: floor,
            key: floor,
            label: t('precision.row.' + floor),
            hint:
              floor === 'any'
                ? t('precision.row.any.hint')
                : t('precision.wireLevels', {
                    levels: PRECISION_WIRE_LEVELS[floor].join(', '),
                  }),
            selected: chosen !== '' && floor === chosen,
          })),
        );
      }
      return [
        {
          value: '',
          key: 'inherit',
          label: t('preset.inherit', { preset: view.presetLabel(view.profileDefault) }),
          hint: '',
          selected: view.chosenPreset === '',
        },
      ].concat(
        PRESET_IDS.map((id) => ({
          value: id,
          key: id,
          label: view.presetLabel(id),
          hint: '',
          selected: id === view.chosenPreset,
        })),
      );
    }

    /**
     * The root pane's cells, in the frozen order: Tier, Precision, Provider. Each states
     * what the Session currently runs on — the preset label, the floor's short label
     * (`Any` when nothing is filtered), and the endpoint (`Auto` until one is pinned) —
     * because the cell is the only place all three values are visible before a drill-in.
     *
     * A pin owns the first two: the endpoint decides its own tier and precision, so those
     * cells state the endpoint's values and are `disabled`, which both refuses the drill
     * and drops them from the keyboard's `:not([disabled])` walk. The Provider cell is the
     * one that can still be opened, because it is the one that can undo the pin.
     *
     * `view`: `{ presetLabel, activePreset, switchingPreset, floor, provider }`, where
     * `provider` is the pin the Session carries (`{ tag, name, tier, precision }`) or null.
     */
    function chipRootCells(t, view) {
      const known = isPlainObject(view) ? view : {};
      const tierLabel = t('chip.facet.tier');
      const precisionLabel = t('chip.facet.precision');
      const providerLabel = t('chip.facet.provider');
      const toolsLabel = t('chip.facet.tools');
      const pin = normalizeProviderPin(known.provider);
      /* The Tools cell exists only when the Host answered `/server-tools`: an older Host
         keeps the three-cell menu it shipped with instead of offering a 404ing write. */
      const hasTools = isPlainObject(known.tools);
      /* An OpenRouter preset on the model id owns all cells: nothing here is sent. */
      const byPreset = typeof known.orPreset === 'string' && known.orPreset !== '';
      if (byPreset) {
        const value = t('chip.orPreset.value');
        const facets = [
          ['tier', tierLabel],
          ['precision', precisionLabel],
          ['provider', providerLabel],
        ];
        if (hasTools) facets.push(['tools', toolsLabel]);
        return facets.map((entry) => ({
          facet: entry[0],
          label: entry[1],
          value: value,
          disabled: true,
          ariaLabel: t('chip.cellAria', { label: entry[1], value: value }),
        }));
      }
      const pinned = pin !== null;
      const tierValue = pinned
        ? providerTierLabel(t, pin.tier)
        : known.switchingPreset === true
          ? t('tier.switching')
          : known.presetLabel(known.activePreset);
      const floor = precisionFloorOf(known.floor);
      const precisionValue = pinned
        ? providerPrecisionLabel(t, pin.precision)
        : floor === 'any'
          ? t('precision.row.any')
          : precisionShortLabel(t, floor);
      const providerValue = pinnedProviderLabel(t, pin);
      const cells = [
        {
          facet: 'tier',
          label: tierLabel,
          value: tierValue,
          disabled: pinned,
          ariaLabel: t('chip.cellAria', { label: tierLabel, value: tierValue }),
        },
        {
          facet: 'precision',
          label: precisionLabel,
          value: precisionValue,
          disabled: pinned,
          ariaLabel: t('chip.cellAria', { label: precisionLabel, value: precisionValue }),
        },
        {
          facet: 'provider',
          label: providerLabel,
          value: providerValue,
          disabled: false,
          ariaLabel: t('chip.cellAria', { label: providerLabel, value: providerValue }),
        },
      ];
      if (hasTools) {
        const toolsValue = toolsCellValue(t, known.tools);
        cells.push({
          facet: 'tools',
          label: toolsLabel,
          value: toolsValue,
          disabled: false,
          ariaLabel: t('chip.cellAria', { label: toolsLabel, value: toolsValue }),
        });
      }
      return cells;
    }

    /**
     * The keyboard ladder of the two-level menu: Escape and Shift+Tab leave a drilled pane
     * for the root one, and from the root pane they close the popover. Returns the pane to
     * show, or null for "close"; every other key leaves the pane alone.
     */
    function chipPaneAfterKey(pane, key, shiftKey) {
      if (key !== 'Escape' && !(key === 'Tab' && shiftKey === true)) return pane;
      return pane === CHIP_PANE_ROOT ? null : CHIP_PANE_ROOT;
    }


    /**
     * The preset table a picker renders. `/targets` carries `tier: { default, presets }`;
     * anything else (an older relay, a half-read response) degrades to the built-in list
     * rather than throwing the settings page out of its error boundary.
     */
    function normalizePresetTable(value) {
      const table = isPlainObject(value) ? value : {};
      const advertised = Array.isArray(table.presets) ? table.presets : [];
      const presets = advertised.filter(
        (id) => typeof id === 'string' && PRESET_IDS.includes(id),
      );
      const known = presets.length > 0 ? presets : PRESET_IDS.slice();
      const fallback = presetFromLegacyTier(table.default) ?? 'none';
      return {
        presets: known,
        default: known.includes(fallback) ? fallback : known[0],
      };
    }

    /**
     * The precision table `/targets` carries: which floors a picker offers, and the one
     * every unchosen Session inherits. Null means the Host predates the field, so the page
     * does not offer a control whose write would 404 — the same rule the provider-facts
     * sort follows.
     *
     * The default keeps the floor's own unknown-precision answer when the Host names no
     * boolean, because that is what the relay's normaliser would store: the page must show
     * the preference that is actually in force, not a second reading of it.
     */
    function normalizePrecisionTable(value) {
      if (!isPlainObject(value)) return null;
      const known = precisionFloorList(value.floors);
      const raw = isPlainObject(value.default) ? value.default : {};
      const floor = precisionFloorOf(raw.floor);
      const includeUnknown =
        typeof raw.includeUnknown === 'boolean'
          ? raw.includeUnknown
          : precisionIncludeUnknownDefault(floor);
      return {
        /* A default floor the Host did not list still has to be selectable, or the picker
           would open on a value it cannot name. */
        floors: known.includes(floor) ? known : [floor].concat(known),
        default: { floor: floor, includeUnknown: includeUnknown },
      };
    }

    /** A control-route failure message, from either envelope this plugin has shipped. */
    function controlErrorMessage(payload, fallback) {
      const nested = payloadErrorMessage(payload);
      if (nested !== '') return nested;
      if (isPlainObject(payload)) {
        const flat = stringValue(payload.error).trim();
        if (flat !== '') return flat;
      }
      return fallback;
    }

    /**
     * The first candidate that names both a provider and a model, normalised to the three
     * fields a selection carries. Composer seats read the durable projection and the shared
     * `ModelDirectory` in a fixed order; this collapses that list to one truth so the chip
     * has a single `selection` to badge and to submit, effort included.
     */
    function firstSelection(candidates) {
      for (const candidate of Array.isArray(candidates) ? candidates : []) {
        if (!isPlainObject(candidate)) continue;
        const provider = stringValue(candidate.provider).trim();
        const model = stringValue(candidate.model).trim();
        if (provider === '' || model === '') continue;
        const effort = stringValue(candidate.reasoningEffort).trim();
        return effort === '' ? { provider: provider, model: model } : { provider: provider, model: model, reasoningEffort: effort };
      }
      return null;
    }

    /* ------------------------------------------------------------------ normalizers */

    function normalizeRecent(rawEntry) {
      if (!isPlainObject(rawEntry)) return null;
      const prompt = finiteNumber(rawEntry.promptTokens);
      const completion = finiteNumber(rawEntry.completionTokens);
      let tokens = null;
      if (prompt !== null || completion !== null) {
        tokens = (prompt === null ? 0 : prompt) + (completion === null ? 0 : completion);
      }
      const at = typeof rawEntry.at === 'string' || typeof rawEntry.at === 'number' ? rawEntry.at : '';
      const tier = stringValue(rawEntry.tier).trim();
      /* The recent table shows a preset, not the wire tier, because a sort preset sends no
         tier at all; the Host reports the outcome a person picked beside the raw field. */
      const preset = stringValue(rawEntry.preset).trim();
      const statusNumber = finiteNumber(rawEntry.status);
      const statusText = stringValue(rawEntry.status).trim();
      return {
        at,
        tier: tier === '' ? null : tier,
        preset: preset === '' ? null : preset,
        model: stringValue(rawEntry.model).trim(),
        streaming: rawEntry.streaming === true,
        status: statusNumber !== null ? statusNumber : statusText === '' ? null : statusText,
        ms: finiteNumber(rawEntry.ms),
        bytes: finiteNumber(rawEntry.bytes),
        tokens,
      };
    }

    function normalizeMounts(rawRoutes, byTier) {
      const mounts = [];
      const seen = Object.create(null);

      const push = (rawPath, rawTier) => {
        const path = stringValue(rawPath).trim();
        if (path === '' || seen[path] === true) return;
        seen[path] = true;
        const tierText = stringValue(rawTier).trim();
        const tier = tierText === '' ? null : tierText;
        let stats = null;
        if (tier === null) {
          stats = isPlainObject(byTier.default) ? byTier.default : null;
        } else if (isPlainObject(byTier[tier])) {
          stats = byTier[tier];
        }
        mounts.push({
          path,
          tier,
          requests: stats === null ? 0 : stats.requests,
          promptTokens: stats === null ? 0 : stats.promptTokens,
          completionTokens: stats === null ? 0 : stats.completionTokens,
        });
      };

      if (Array.isArray(rawRoutes)) {
        for (const entry of rawRoutes) {
          if (typeof entry === 'string') {
            push(entry, null);
            continue;
          }
          if (!isPlainObject(entry)) continue;
          let path = entry.path;
          if (path === undefined) path = entry.mount;
          if (path === undefined) path = entry.prefix;
          if (path === undefined) path = entry.route;
          push(path, entry.tier === undefined ? null : entry.tier);
        }
      } else if (isPlainObject(rawRoutes)) {
        for (const path of Object.keys(rawRoutes)) {
          const value = rawRoutes[path];
          if (isPlainObject(value)) push(path, value.tier === undefined ? null : value.tier);
          else push(path, value);
        }
      }

      mounts.sort(compareMounts);
      return mounts;
    }

    /**
     * One row per routing outcome, on the mount that pins it. The relay keeps serving the
     * older names — `/auto/v1` asks for the same thing as `/v1`, `/fast/v1` predates
     * `priority`, and `/scale/v1` names a tier no endpoint honours — but listing an alias
     * beside its canonical sibling offers one pin three times over.
     */
    function pinnedMounts(mounts) {
      const canonical = [
        ['none', null],
        ['standard', 'default'],
        ['flex', 'flex'],
        ['priority', 'priority'],
        ['ultra', 'ultrafast'],
      ];
      const rows = [];
      for (const entry of canonical) {
        const mount = mounts.find((candidate) => candidate.tier === entry[1]);
        if (mount !== undefined) rows.push({ preset: entry[0], mount: mount });
      }
      return rows;
    }

    /**
     * Validate the `/status` payload. Returns null for an unexpected shape, which makes
     * the page render its error/offline state instead of throwing inside the slot.
     */
    function normalizeStatusPayload(payload) {
      if (!isPlainObject(payload)) return null;
      if (payload.ok === false) return null;
      if (!isPlainObject(payload.metrics)) return null;

      const byTierSource = isPlainObject(payload.metrics.byTier) ? payload.metrics.byTier : {};
      const byTier = {};
      for (const key of Object.keys(byTierSource)) {
        const entry = byTierSource[key];
        if (!isPlainObject(entry)) continue;
        byTier[key] = {
          requests: countNumber(entry.requests),
          promptTokens: countNumber(entry.promptTokens),
          completionTokens: countNumber(entry.completionTokens),
          multiplier: finiteNumber(entry.multiplier),
          effectiveTokens: countNumber(entry.effectiveTokens),
          costUsd: finiteNumber(entry.costUsd),
        };
      }

      const recent = [];
      const recentSource = Array.isArray(payload.metrics.recent) ? payload.metrics.recent : [];
      for (const entry of recentSource) {
        if (recent.length >= RECENT_LIMIT) break;
        const normalized = normalizeRecent(entry);
        if (normalized !== null) recent.push(normalized);
      }

      const address = isPlainObject(payload.address) ? payload.address : {};
      return {
        version: stringValue(payload.version).trim(),
        origin: stringValue(address.origin).trim(),
        upstream: stringValue(payload.upstream).trim(),
        /* The sidebar card's flag. `available` keeps "this Host has no such preference"
           apart from "it is off", so the settings page does not offer a checkbox that no
           endpoint would answer. */
        usageWidget: {
          available: isPlainObject(payload.usageWidget),
          enabled: isPlainObject(payload.usageWidget) && payload.usageWidget.enabled === true,
        },
        /* The optional `user` identifier, read the same way: a Host that predates the
           preference answers no object at all, and the page then offers no checkbox for a
           write that would 404. `id` is shown so the operator can see what is sent. */
        userTracking: {
          available: isPlainObject(payload.userTracking),
          enabled: isPlainObject(payload.userTracking) && payload.userTracking.enabled === true,
          id: isPlainObject(payload.userTracking) ? stringValue(payload.userTracking.id).trim() : '',
        },
        mounts: normalizeMounts(payload.routes, byTier),
        metrics: {
          startedAt: stringValue(payload.metrics.startedAt),
          requests: countNumber(payload.metrics.requests),
          errors: countNumber(payload.metrics.errors),
          streamingRequests: countNumber(payload.metrics.streamingRequests),
          promptTokens: countNumber(payload.metrics.promptTokens),
          completionTokens: countNumber(payload.metrics.completionTokens),
          bytes: countNumber(payload.metrics.bytes),
          // Money, not the multiplier weight; null means the Host predates the field and
          // the page then simply omits the cost rows instead of printing $0.
          costUsd: finiteNumber(payload.metrics.costUsd),
          todayUsd: finiteNumber(payload.metrics.todayUsd),
          byTier,
          effectiveMultiplier: finiteNumber(payload.metrics.effectiveMultiplier),
          recent,
        },
      };
    }

    /**
     * One recent relayed request, as the details dialog shows it.
     *
     * Cost stays nullable: a failed call, or a stream the caller aborted before the usage
     * chunk, has no billed amount, and printing `$0` would claim the call was free. The raw
     * OpenRouter fields come from the envelope the Host sniffs; a Host that predates one of
     * them leaves it empty and the dialog says "not reported" instead of inventing a value.
     * A cost is read under the Host row's name, the relay sniffer's own name or the wire's
     * snake_case `cost_details` key, because either half may forward what the other named.
     */
    function normalizeUsageRecent(rawEntry) {
      if (!isPlainObject(rawEntry)) return null;
      const details = isPlainObject(rawEntry.costDetails)
        ? rawEntry.costDetails
        : isPlainObject(rawEntry.cost_details)
          ? rawEntry.cost_details
          : null;
      const money = (fields, wire) => {
        for (const field of fields) {
          const direct = finiteNumber(rawEntry[field]);
          if (direct !== null) return direct;
        }
        return details === null ? null : finiteNumber(details[wire]);
      };
      const preset = stringValue(rawEntry.preset).trim();
      const tier = stringValue(rawEntry.tier).trim();
      return {
        at: finiteNumber(rawEntry.at),
        tier: tier === '' ? null : tier,
        preset: preset === '' ? null : preset,
        model: stringValue(rawEntry.model).trim(),
        servedModel: stringValue(rawEntry.servedModel).trim(),
        servedTier: stringValue(rawEntry.servedTier).trim(),
        /* The upstream that answered, and the session the call belonged to: both are on
           every relayed request, and both are what makes the Requests/Sessions tabs useful. */
        providerName: stringValue(rawEntry.providerName).trim(),
        sessionId: stringValue(rawEntry.sessionId).trim(),
        sessionTitle: stringValue(rawEntry.sessionTitle).trim(),
        status: finiteNumber(rawEntry.status),
        ms: finiteNumber(rawEntry.ms),
        streaming: rawEntry.streaming === true,
        promptTokens: finiteNumber(rawEntry.promptTokens),
        completionTokens: finiteNumber(rawEntry.completionTokens),
        cacheReadTokens: finiteNumber(rawEntry.cacheReadTokens),
        cacheWriteTokens: finiteNumber(rawEntry.cacheWriteTokens),
        costUsd: finiteNumber(rawEntry.costUsd),
        // The upstream leg is what the caller's own provider key was billed when OpenRouter
        // passed the call through (BYOK). It is a separate charge from `costUsd`, never a
        // part of it, so the two are shown apart and never added.
        upstreamCostUsd: money(['upstreamCostUsd'], 'upstream_inference_cost'),
        promptCostUsd: money(['promptCostUsd', 'upstreamPromptCostUsd'], 'upstream_inference_prompt_cost'),
        completionCostUsd: money(
          ['completionCostUsd', 'upstreamCompletionCostUsd'],
          'upstream_inference_completions_cost',
        ),
        toolCostUsd: money(['serverToolCostUsd'], 'server_tool_cost'),
        byok: rawEntry.byok === true,
        genId: stringValue(rawEntry.genId).trim(),
      };
    }

    /**
     * The sidebar card's own reading of `/status`.
     *
     * Null means "draw nothing", and one check per refusal: the feature is off
     * (`usageWidget.enabled`), the relay owns no socket (`bound`), or the Host predates the
     * money fields (`metrics.costUsd`). A card in the sidebar has no room to explain a
     * guess, so an older Host simply shows no card.
     */
    function normalizeUsageStatus(payload) {
      if (!isPlainObject(payload)) return null;
      if (payload.ok === false) return null;
      if (payload.bound !== true) return null;
      if (!isPlainObject(payload.usageWidget)) return null;
      if (payload.usageWidget.enabled !== true) return null;
      if (!isPlainObject(payload.metrics)) return null;
      const totalUsd = finiteNumber(payload.metrics.costUsd);
      if (totalUsd === null) return null;

      /* Today's models, already sorted by spend; the card draws the same order. A row
         without a model name (a failed call before routing) has nothing to label. */
      const byModel = [];
      const byModelSource = Array.isArray(payload.metrics.byModel) ? payload.metrics.byModel : [];
      for (const entry of byModelSource) {
        if (!isPlainObject(entry)) continue;
        const model = stringValue(entry.model).trim();
        if (model === '') continue;
        byModel.push({
          model,
          requests: countNumber(entry.requests),
          promptTokens: countNumber(entry.promptTokens),
          completionTokens: countNumber(entry.completionTokens),
          cacheReadTokens: countNumber(entry.cacheReadTokens),
          cacheWriteTokens: countNumber(entry.cacheWriteTokens),
          costUsd: finiteNumber(entry.costUsd),
        });
      }

      /* Per-tier buckets are process-local, so they can be empty right after a Host reload
         while the retained day totals still carry money; an empty table is then correct. */
      const byTier = [];
      const byTierSource = isPlainObject(payload.metrics.byTier) ? payload.metrics.byTier : {};
      for (const key of Object.keys(byTierSource)) {
        const entry = byTierSource[key];
        if (!isPlainObject(entry)) continue;
        const requests = countNumber(entry.requests);
        if (requests === 0) continue;
        byTier.push({
          tier: key,
          requests,
          costUsd: finiteNumber(entry.costUsd),
          multiplier: finiteNumber(entry.multiplier),
        });
      }
      byTier.sort((left, right) => {
        const leftCost = left.costUsd === null ? 0 : left.costUsd;
        const rightCost = right.costUsd === null ? 0 : right.costUsd;
        if (rightCost !== leftCost) return rightCost - leftCost;
        return left.tier < right.tier ? -1 : left.tier > right.tier ? 1 : 0;
      });

      const recent = [];
      const recentSource = Array.isArray(payload.metrics.recent) ? payload.metrics.recent : [];
      for (const entry of recentSource) {
        if (recent.length >= USAGE_RECENT_LIMIT) break;
        const normalized = normalizeUsageRecent(entry);
        if (normalized !== null) recent.push(normalized);
      }

      /* Cost per session, already ordered by spend by the Host. Process-local, like the
         per-tier buckets: a Host reload empties it while the day totals still carry money. */
      const bySession = [];
      const bySessionSource = Array.isArray(payload.metrics.bySession) ? payload.metrics.bySession : [];
      for (const entry of bySessionSource) {
        if (!isPlainObject(entry)) continue;
        const session = stringValue(entry.session).trim();
        if (session === '') continue;
        bySession.push({
          session,
          requests: countNumber(entry.requests),
          promptTokens: countNumber(entry.promptTokens),
          completionTokens: countNumber(entry.completionTokens),
          costUsd: finiteNumber(entry.costUsd),
          lastAt: finiteNumber(entry.lastAt),
          title: stringValue(entry.title).trim(),
        });
      }

      return {
        /* A partial Host can report the total without today; the card then says "not
           reported" for the day rather than $0.00. */
        todayUsd: finiteNumber(payload.metrics.todayUsd),
        totalUsd,
        byModel,
        byTier,
        bySession,
        recent,
      };
    }

    /** One money bucket from `/session-usage`; null when its cost is not a number. */
    function normalizeSessionCostPart(value) {
      if (!isPlainObject(value)) return null;
      const costUsd = finiteNumber(value.costUsd);
      if (costUsd === null) return null;
      return {
        requests: countNumber(value.requests),
        promptTokens: countNumber(value.promptTokens),
        completionTokens: countNumber(value.completionTokens),
        costUsd,
      };
    }

    /**
     * One Session's cost answer from `/session-usage`. Null means the route or its
     * shape is absent, so the header draws nothing rather than a confident `$0.00`.
     */
    function normalizeSessionUsage(payload) {
      if (!isPlainObject(payload) || payload.ok !== true) return null;
      const session = stringValue(payload.session).trim();
      if (session === '') return null;
      const own = normalizeSessionCostPart(payload.own);
      const total = normalizeSessionCostPart(payload.total);
      const subagentsPart = normalizeSessionCostPart(payload.subagents);
      if (own === null || total === null || subagentsPart === null) return null;
      const subagents = Object.assign(
        { sessions: countNumber(payload.subagents.sessions) },
        subagentsPart,
      );
      const turns = [];
      const source = Array.isArray(payload.turns) ? payload.turns : [];
      for (const entry of source) {
        if (!isPlainObject(entry)) continue;
        const turn = finiteNumber(entry.turn);
        if (turn === null || turn < 0 || Math.floor(turn) !== turn) continue;
        const part = normalizeSessionCostPart(entry);
        if (part === null) continue;
        turns.push(Object.assign({ turn: turn }, part));
      }
      const subagentSessions = [];
      const rowSource = Array.isArray(payload.subagentSessions) ? payload.subagentSessions : [];
      for (const entry of rowSource) {
        if (!isPlainObject(entry)) continue;
        const rowSession = stringValue(entry.session).trim();
        if (rowSession === '') continue;
        const part = normalizeSessionCostPart(entry);
        if (part === null) continue;
        subagentSessions.push({
          session: rowSession,
          title: stringValue(entry.title).trim(),
          name: stringValue(entry.name).trim(),
          requests: part.requests,
          promptTokens: part.promptTokens,
          completionTokens: part.completionTokens,
          costUsd: part.costUsd,
          lastAt: finiteNumber(entry.lastAt),
        });
      }
      return {
        session: session,
        own: own,
        subagents: subagents,
        subagentSessions: subagentSessions,
        total: total,
        turns: turns,
      };
    }

    /** One token/cost bucket of a `/turn-cost` answer. */
    function normalizeTurnBucket(value) {
      if (!isPlainObject(value)) return null;
      const costUsd = finiteNumber(value.costUsd);
      if (costUsd === null) return null;
      return {
        requests: countNumber(value.requests),
        promptTokens: countNumber(value.promptTokens),
        completionTokens: countNumber(value.completionTokens),
        cacheReadTokens: countNumber(value.cacheReadTokens),
        cacheWriteTokens: countNumber(value.cacheWriteTokens),
        reasoningTokens: countNumber(value.reasoningTokens),
        costUsd,
      };
    }

    /** One mapped model call in a response detail. */
    function normalizeTurnCall(entry) {
      if (!isPlainObject(entry)) return null;
      const costUsd = finiteNumber(entry.costUsd);
      if (costUsd === null) return null;
      return {
        at: finiteNumber(entry.at),
        model: stringValue(entry.model).trim(),
        promptTokens: countNumber(entry.promptTokens),
        completionTokens: countNumber(entry.completionTokens),
        cacheReadTokens: countNumber(entry.cacheReadTokens),
        cacheWriteTokens: countNumber(entry.cacheWriteTokens),
        reasoningTokens: countNumber(entry.reasoningTokens),
        costUsd,
        providerName: stringValue(entry.providerName).trim(),
        servedTier: stringValue(entry.servedTier).trim(),
        preset: stringValue(entry.preset).trim(),
      };
    }

    /** One response's detail from `/turn-cost`. Null means the route or shape is absent. */
    function normalizeTurnUsage(payload) {
      if (!isPlainObject(payload) || payload.ok !== true) return null;
      const session = stringValue(payload.session).trim();
      const turn = finiteNumber(payload.turn);
      if (session === '' || turn === null || turn < 0 || Math.floor(turn) !== turn) return null;
      const total = normalizeTurnBucket(payload.total);
      if (total === null) return null;
      const models = [];
      for (const entry of Array.isArray(payload.models) ? payload.models : []) {
        if (!isPlainObject(entry)) continue;
        const bucket = normalizeTurnBucket(entry);
        if (bucket === null) continue;
        models.push(Object.assign({ model: stringValue(entry.model).trim() }, bucket));
      }
      const calls = [];
      for (const entry of Array.isArray(payload.calls) ? payload.calls : []) {
        const call = normalizeTurnCall(entry);
        if (call !== null) calls.push(call);
      }
      return { session: session, turn: turn, total: total, models: models, calls: calls };
    }

    /** Validate the `/targets` payload; null means an unexpected shape. */
    function normalizeTargets(payload) {
      if (!isPlainObject(payload)) return null;

      const sources = [];
      if (Array.isArray(payload.sources)) {
        for (const entry of payload.sources) {
          if (!isPlainObject(entry)) continue;
          const key = stringValue(entry.key).trim();
          if (key === '') continue;
          const attachedTier = stringValue(entry.attachedTier).trim();
          sources.push({
            key,
            displayName: stringValue(entry.displayName).trim() || key,
            api: stringValue(entry.api).trim(),
            apiKeyEnv: stringValue(entry.apiKeyEnv).trim(),
            baseURL: stringValue(entry.baseURL).trim(),
            provider: normalizeProviderKind(entry.provider, detectProviderFromUpstream(entry.baseURL)),
            modelCount: countNumber(entry.modelCount),
            attachedTier: attachedTier === '' ? null : attachedTier,
            /* The per-endpoint target this row mounts, when the relay mounted one. It is
               the family key shared by every tier sibling, and the composer chip refuses
               to retier a row without it (a plain upstream link has no tier family). */
            targetId: stringValue(entry.targetId).trim(),
          });
        }
      }

      const created = [];
      if (Array.isArray(payload.created)) {
        for (const entry of payload.created) {
          if (!isPlainObject(entry)) continue;
          const name = stringValue(entry.name).trim();
          if (name === '') continue;
          const tier = stringValue(entry.tier).trim();
          created.push({
            name,
            source: stringValue(entry.source).trim(),
            tier: tier === '' ? null : tier,
            baseURL: stringValue(entry.baseURL).trim(),
            provider: normalizeProviderKind(entry.provider, detectProviderFromUpstream(entry.baseURL)),
            modelCount: countNumber(entry.modelCount),
            // Models on this route the composer cannot offer an effort selector
            // for. Zero is the calm case and renders no hint at all.
            missingReasoning: countNumber(entry.missingReasoning),
          });
        }
      }

      /* Targets this card attached to a provider row. `route` names the row that
         currently points here, when one does; `id` is what detach needs. */
      const custom = [];
      if (Array.isArray(payload.custom)) {
        for (const entry of payload.custom) {
          if (!isPlainObject(entry)) continue;
          const id = stringValue(entry.id).trim();
          if (id === '') continue;
          const tier = stringValue(entry.tier).trim();
          custom.push({
            id,
            upstream: stringValue(entry.upstream).trim(),
            tier: tier === '' ? null : tier,
            provider: normalizeProviderKind(entry.provider, detectProviderFromUpstream(entry.upstream)),
            mount: stringValue(entry.mount).trim(),
            baseURL: stringValue(entry.baseURL).trim(),
            route: stringValue(entry.route).trim(),
          });
        }
      }

      let reasoning = null;
      if (isPlainObject(payload.reasoning)) {
        const fill = stringValue(payload.reasoning.fill).trim();
        if (fill === 'never' || fill === 'evidence' || fill === 'default') {
          const levels = [];
          if (Array.isArray(payload.reasoning.levels)) {
            for (const level of payload.reasoning.levels) {
              const name = stringValue(level).trim();
              if (name !== '') levels.push(name);
            }
          }
          reasoning = { fill: fill, levels: levels };
        }
      }

      /* The tier table: which tiers a Session may pick, and the one an unchosen
         Session inherits. Absent on an older Host, so both halves stay optional. */
      let tierDefault = null;
      let tiers = [];
      if (isPlainObject(payload.tier)) {
        const fallback = stringValue(payload.tier.default).trim();
        tierDefault = fallback === '' ? null : fallback;
        if (Array.isArray(payload.tier.tiers)) {
          for (const level of payload.tier.tiers) {
            const name = stringValue(level).trim();
            if (name !== '' && tiers.indexOf(name) === -1) tiers.push(name);
          }
        }
      }

      return {
        available: payload.available !== false,
        reason: stringValue(payload.reason).trim(),
        sources,
        created,
        custom,
        reasoning,
        tier: { default: tierDefault, tiers: tiers },
        /* The other profile preference: the floor an unchosen Session inherits. Absent on
           a Host that predates it, and the page then draws no control for it. */
        precision: normalizePrecisionTable(payload.precision),
        /* The two provider kinds' preset defaults, so settings and the chip can read them
           without a second request. Missing on an older Host and filled with built-ins. */
        providers: normalizeProviderDefaults(payload.providers),
      };
    }

    /** Validate the `/routes/repair` payload; null means an unexpected shape. */
    function normalizeRepairPayload(payload) {
      if (!isPlainObject(payload)) return null;
      if (!Array.isArray(payload.patched) || !Array.isArray(payload.unresolved)) return null;
      let models = 0;
      for (const entry of payload.patched) {
        if (!isPlainObject(entry)) continue;
        if (Array.isArray(entry.models)) models += entry.models.length;
      }
      return {
        changed: payload.changed === true,
        models: models,
        unresolved: payload.unresolved.length,
      };
    }

    /* ------------------------------------------------------------------ clipboard */

    /* The GUI runs in a secure context (loopback is treated as trustworthy), so the async
       Clipboard API is available. Deliberately no textarea/execCommand fallback: this page
       must not add or move nodes outside its own subtree. When the write is unavailable or
       refused, the caller renders a "could not copy" state instead of failing silently. */
    function writeClipboard(text) {
      try {
        if (
          typeof navigator !== 'undefined' &&
          navigator.clipboard &&
          typeof navigator.clipboard.writeText === 'function'
        ) {
          return navigator.clipboard.writeText(text).then(
            () => true,
            () => false,
          );
        }
      } catch (error) {
        return Promise.resolve(false);
      }
      return Promise.resolve(false);
    }

    /* ------------------------------------------------------------------ styles */

    /* Theme tokens only, each with a plain CSS fallback so the page still reads well if
       a token is renamed upstream. Inline styles only: no global CSS, no class names. */

    /* A route can point at an endpoint reporting hundreds of models; render a window
       and let the filter do the work rather than mounting them all. */
    const PICKER_LIMIT = 150;

    const COLORS = {
      primary: 'var(--dsw-alias-label-primary, CanvasText)',
      secondary: 'var(--dsw-alias-label-secondary, GrayText)',
      tertiary: 'var(--dsw-alias-label-tertiary, GrayText)',
      // The quieter tone the shell prints the second half of a compound control in: the composer's
      // model seat writes its effort this way, so the routing chip writes its floor the same way.
      caption: 'var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary, GrayText))',
      border: 'var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.12))',
      borderStrong: 'var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.2))',
      layerTwo: 'var(--dsw-alias-bg-layer-2, ButtonFace)',
      success: 'var(--dsw-alias-state-success-primary, #2f9e44)',
      error: 'var(--dsw-alias-state-error-primary, #c92a2a)',
      warn: 'var(--dsw-alias-state-warn-primary, #b08800)',
      brand: 'var(--dsw-alias-brand-primary, Highlight)',
      fill: 'var(--dsw-alias-fill-l1, rgba(0, 0, 0, 0.06))',
      // The modal scrim the shell paints behind its own dialogs, so the overlay dims with
      // the theme instead of a fixed black that the light theme would over-darken.
      mask: 'var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.42))',
    };

    const FONTS = {
      body: 'var(--dsw-font-xs-13, 400 13px/1.5 system-ui, sans-serif)',
      strong: 'var(--dsw-font-xs-strong-13, 600 13px/1.5 system-ui, sans-serif)',
      small: 'var(--dsw-font-xxs-12, 400 12px/1.5 system-ui, sans-serif)',
      smallStrong: 'var(--dsw-font-xxs-strong-12, 600 12px/1.5 system-ui, sans-serif)',
      tiny: 'var(--dsw-font-xxxs-11, 400 11px/1.45 system-ui, sans-serif)',
      metric: 'var(--dsw-font-base-strong-16, 600 16px/1.4 system-ui, sans-serif)',
      mono: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
    };

    const visuallyHidden = {
      position: 'absolute',
      width: '1px',
      height: '1px',
      margin: '-1px',
      padding: 0,
      border: 0,
      overflow: 'hidden',
      clip: 'rect(0 0 0 0)',
      clipPath: 'inset(50%)',
      whiteSpace: 'nowrap',
    };

    const codeStyle = {
      font: FONTS.small,
      fontFamily: FONTS.mono,
      color: COLORS.primary,
      overflowWrap: 'anywhere',
    };

    const mutedCodeStyle = {
      font: FONTS.tiny,
      fontFamily: FONTS.mono,
      color: COLORS.secondary,
      overflowWrap: 'anywhere',
    };

    /*
     * Page layout follows the shipped settings pages: one 720px column, 12px gaps, the
     * panel supplies the background (a card border here would draw a box inside a box).
     */
    const PAGE_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '12px',
      minWidth: 0,
      maxWidth: '720px',
      boxSizing: 'border-box',
      color: COLORS.primary,
      font: FONTS.body,
      textAlign: 'left',
    };

    /*
     * Five questions, five tabs.
     *
     * The page used to be one column: mounts, spend, routes, display, privacy and recent.
     * They answer different questions ("is it healthy", "which base URL", "what did it
     * cost", "what does one endpoint row say", "what leaves this machine") and stacking
     * them made every reader scroll past four answers to reach the fifth. The tab bar is
     * sticky so switching stays available while a panel scrolls, and its background is
     * the modal's own layer so the bar covers what moves under it instead of drawing a
     * coloured band across the page.
     */
    const SETTINGS_TAB_IDS = Object.freeze(['overview', 'routing', 'tools', 'endpoints', 'display', 'privacy']);
    const SETTINGS_TAB_ID_PREFIX = 'openrouter-plus-tab-';
    const SETTINGS_TAB_PANEL_ID = 'openrouter-plus-settings-panel';
    const SETTINGS_TAB_BAR_STYLE = {
      display: 'flex',
      alignItems: 'stretch',
      gap: '18px',
      position: 'sticky',
      top: 0,
      zIndex: 2,
      minWidth: 0,
      margin: 0,
      padding: 0,
      overflowX: 'auto',
      scrollbarWidth: 'none',
      background: COLORS.layerTwo,
      borderBottom: '1px solid ' + COLORS.border,
    };
    /* The panel is the tab's own scroll target and the one node that carries the ARIA
       link back to the selected tab; each panel body stacks its sections at the page gap. */
    const SETTINGS_TAB_PANEL_STYLE = { minWidth: 0 };
    const SETTINGS_TAB_STACK_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '12px',
      minWidth: 0,
    };
    /** One label: selected reads by weight and the underline, not by colour alone. */
    const settingsTabStyle = (active) => ({
      appearance: 'none',
      border: 0,
      margin: 0,
      padding: '10px 1px 8px',
      marginBottom: '-1px',
      borderBottom: '2px solid ' + (active ? COLORS.primary : 'transparent'),
      background: 'transparent',
      color: active ? COLORS.primary : COLORS.secondary,
      font: active ? FONTS.strong : FONTS.body,
      lineHeight: '18px',
      whiteSpace: 'nowrap',
      cursor: 'pointer',
      outlineOffset: '2px',
    });

    const HEADER_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '4px',
      minWidth: 0,
      paddingBottom: '12px',
    };

    const HEADER_ROW_STYLE = {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '6px 8px',
      minWidth: 0,
    };

    /* Matches the section titles the settings shell renders: 16/24, medium. */
    const TITLE_STYLE = { fontSize: 16, fontWeight: 500, lineHeight: '24px', margin: 0, color: COLORS.primary };

    /* The one-line description under the title, same size and tone as a shipped section intro. */
    const INTRO_STYLE = { margin: 0, fontSize: 14, lineHeight: '22px', color: COLORS.tertiary };

    const STATUS_TEXT_STYLE = { font: FONTS.small, color: COLORS.secondary };

    const META_ROW_STYLE = {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '4px 14px',
      minWidth: 0,
      color: COLORS.secondary,
      font: FONTS.small,
    };

    const META_ITEM_STYLE = {
      display: 'inline-flex',
      alignItems: 'baseline',
      gap: '6px',
      minWidth: 0,
    };

    const META_LABEL_STYLE = { color: COLORS.secondary, font: FONTS.tiny, whiteSpace: 'nowrap' };

    const TABLE_STYLE = {
      width: '100%',
      maxWidth: '100%',
      borderCollapse: 'collapse',
      tableLayout: 'auto',
    };

    const CAPTION_STYLE = {
      captionSide: 'top',
      textAlign: 'left',
      padding: '0 0 6px',
      color: COLORS.primary,
      font: FONTS.strong,
    };

    const CAPTION_HINT_STYLE = {
      display: 'block',
      marginTop: '2px',
      color: COLORS.secondary,
      font: FONTS.tiny,
      fontWeight: 400,
    };

    const TH_STYLE = {
      padding: '4px 8px 4px 0',
      borderBottom: '1px solid ' + COLORS.border,
      color: COLORS.secondary,
      font: FONTS.small,
      fontWeight: 400,
      textAlign: 'left',
      whiteSpace: 'nowrap',
      verticalAlign: 'bottom',
    };

    const TH_RIGHT_STYLE = {
      padding: '4px 0 4px 8px',
      borderBottom: '1px solid ' + COLORS.border,
      color: COLORS.secondary,
      font: FONTS.small,
      fontWeight: 400,
      textAlign: 'right',
      whiteSpace: 'nowrap',
      verticalAlign: 'bottom',
    };

    const TD_STYLE = {
      padding: '6px 8px 6px 0',
      borderBottom: '1px solid ' + COLORS.border,
      color: COLORS.primary,
      fontVariantNumeric: 'tabular-nums',
      verticalAlign: 'top',
    };

    const TD_RIGHT_STYLE = {
      padding: '6px 0 6px 8px',
      borderBottom: '1px solid ' + COLORS.border,
      color: COLORS.primary,
      fontVariantNumeric: 'tabular-nums',
      textAlign: 'right',
      verticalAlign: 'top',
      whiteSpace: 'nowrap',
    };

    const BADGE_STYLE = {
      display: 'inline-block',
      padding: '0 6px',
      border: '1px solid ' + COLORS.border,
      borderRadius: 'var(--dsw-radius-sm, 6px)',
      background: COLORS.fill,
      color: COLORS.secondary,
      font: FONTS.tiny,
      whiteSpace: 'nowrap',
    };

    const PARAGRAPH_STYLE = { margin: 0, color: COLORS.primary, font: FONTS.body };

    const HINT_STYLE = { margin: 0, color: COLORS.secondary, font: FONTS.small };

    const H4_STYLE = { margin: 0, color: COLORS.primary, font: FONTS.strong };

    const SUB_LABEL_STYLE = { color: COLORS.secondary, font: FONTS.smallStrong };

    /** The settings page's preset table: label above, explanation below. */
    const PRESET_GRID_STYLE = {
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
      gap: '8px 18px',
      minWidth: 0,
      padding: '6px 0',
      borderTop: '1px solid ' + COLORS.border,
    };

    const PRESET_ENTRY_STYLE = { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 };

    const STATS_ROW_STYLE = {
      display: 'flex',
      flexWrap: 'wrap',
      gap: '4px 24px',
      minWidth: 0,
    };

    const STAT_STYLE = { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 };

    const STAT_LABEL_STYLE = { color: COLORS.secondary, font: FONTS.tiny };

    /* Overview's focal number: today's bill first, the figures used to reconcile it beside
       it. The side rows are single-line label/value pairs, so a six-decimal total still fits
       the rail at the settings column's width. */
    const SPEND_HERO_STYLE = {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'flex-start',
      gap: '12px 24px',
      minWidth: 0,
      padding: '2px 0 4px',
    };

    const SPEND_HERO_MAIN_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '1px',
      flex: '1 1 160px',
      minWidth: 0,
    };

    const SPEND_HERO_LABEL_STYLE = { color: COLORS.secondary, font: FONTS.tiny };

    const SPEND_HERO_VALUE_STYLE = {
      color: COLORS.primary,
      fontSize: 30,
      fontWeight: 600,
      lineHeight: '34px',
      letterSpacing: '-0.02em',
      fontVariantNumeric: 'tabular-nums',
    };

    const SPEND_HERO_SIDE_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: 0,
      flex: '0 1 236px',
      minWidth: '190px',
    };

    const SPEND_HERO_ROW_STYLE = {
      display: 'flex',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: '12px',
      minWidth: 0,
      padding: '4px 0',
      borderBottom: '1px solid ' + COLORS.border,
      color: COLORS.secondary,
      font: FONTS.tiny,
    };

    const SPEND_HERO_ROW_LAST_STYLE = Object.assign({}, SPEND_HERO_ROW_STYLE, { borderBottom: 'none' });

    const SPEND_HERO_ROW_VALUE_STYLE = {
      color: COLORS.primary,
      font: FONTS.strong,
      fontVariantNumeric: 'tabular-nums',
      whiteSpace: 'nowrap',
    };

    /* Cost by preset: a bar is the comparison; the request count explains the mix. */
    const COST_BLOCK_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '6px',
      minWidth: 0,
      paddingTop: '4px',
    };

    const COST_BAR_ROW_STYLE = {
      display: 'grid',
      gridTemplateColumns: '104px minmax(0, 1fr) 78px',
      alignItems: 'center',
      gap: '10px',
      minWidth: 0,
    };

    const COST_BAR_LABEL_STYLE = { display: 'flex', flexDirection: 'column', gap: 0, minWidth: 0 };

    const COST_BAR_NAME_STYLE = {
      color: COLORS.secondary,
      font: FONTS.small,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    };

    const COST_BAR_META_STYLE = {
      color: COLORS.secondary,
      font: FONTS.tiny,
      fontVariantNumeric: 'tabular-nums',
      whiteSpace: 'nowrap',
    };

    const COST_BAR_TRACK_STYLE = {
      display: 'block',
      height: '6px',
      borderRadius: '999px',
      background: COLORS.fill,
      overflow: 'hidden',
      minWidth: 0,
    };

    const COST_BAR_FILL_STYLE = {
      display: 'block',
      height: '100%',
      borderRadius: '999px',
      background: COLORS.secondary,
      opacity: 0.7,
    };

    const COST_BAR_VALUE_STYLE = {
      textAlign: 'right',
      color: COLORS.primary,
      font: FONTS.small,
      fontVariantNumeric: 'tabular-nums',
      whiteSpace: 'nowrap',
    };

    const ROW_STYLE = {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: '6px 12px',
      minWidth: 0,
      padding: '6px 0',
      borderTop: '1px solid ' + COLORS.border,
    };

    const ROW_INFO_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '1px',
      flex: '1 1 220px',
      minWidth: 0,
    };

    const ROW_CONTROL_STYLE = {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '6px',
      minWidth: 0,
    };

    const ALERT_STYLE = {
      margin: 0,
      color: COLORS.error,
      font: FONTS.small,
      overflowWrap: 'anywhere',
    };

    const NOTICE_STYLE = { margin: 0, color: COLORS.secondary, font: FONTS.small };

    const WARN_HINT_STYLE = { margin: 0, color: COLORS.warn, font: FONTS.small };

    const REPAIR_ROW_STYLE = {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '4px 12px',
      minWidth: 0,
      paddingTop: '8px',
      marginTop: '2px',
      borderTop: '1px solid ' + COLORS.border,
    };

    /* Provider-row strip: compact enough to sit between a row head and its editor. */
    const STRIP_STYLE = {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '4px 10px',
      minWidth: 0,
      margin: '2px 0 8px',
      color: COLORS.secondary,
      font: FONTS.small,
    };

    const STRIP_LABEL_STYLE = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '6px',
      minWidth: 0,
      color: COLORS.primary,
      font: FONTS.small,
      cursor: 'pointer',
    };

    const STRIP_STATUS_STYLE = {
      display: 'inline-flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '6px',
      minWidth: 0,
      color: COLORS.secondary,
      font: FONTS.small,
    };

    const STRIP_HINT_STYLE = { margin: 0, flexBasis: '100%', color: COLORS.secondary, font: FONTS.tiny };

    /* The live-model row sits under the routing switch on the same card. */
    const STRIP_ACTIONS_STYLE = {
      display: 'inline-flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '6px',
      minWidth: 0,
    };

    /* The model picker needs a real surface: a long scrollable list plus a filter. */
    const STRIP_PICKER_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '6px',
      flexBasis: '100%',
      minWidth: 0,
      padding: '8px',
      border: '1px solid ' + COLORS.border,
      borderRadius: 'var(--dsw-radius-md, 8px)',
      background: COLORS.layerTwo,
    };

    const PICKER_FILTER_STYLE = {
      margin: 0,
      padding: '3px 8px',
      minHeight: '24px',
      boxSizing: 'border-box',
      border: '1px solid ' + COLORS.borderStrong,
      borderRadius: 'var(--dsw-radius-md, 8px)',
      background: COLORS.primary === '' ? undefined : 'transparent',
      color: COLORS.primary,
      font: FONTS.small,
      width: '100%',
    };

    const PICKER_LIST_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
      maxHeight: '240px',
      overflowY: 'auto',
    };

    const PICKER_ROW_STYLE = {
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      padding: '2px 4px',
      minWidth: 0,
      color: COLORS.primary,
      font: FONTS.tiny,
      cursor: 'pointer',
    };

    /* An id the route already declares: visible, but not an invitation to add it. */
    const PICKER_ROW_ADDED_STYLE = { ...PICKER_ROW_STYLE, color: COLORS.secondary, cursor: 'default' };

    /* A model ticked off the route: still listed, visibly on its way out. */
    const PICKER_ROW_REMOVING_STYLE = { ...PICKER_ROW_STYLE, color: COLORS.error, textDecoration: 'line-through' };

    const PICKER_REMOVE_BADGE_STYLE = {
      flex: '0 0 auto',
      marginLeft: 'auto',
      padding: '0 6px',
      borderRadius: '999px',
      border: '1px solid ' + COLORS.error,
      color: COLORS.error,
      font: FONTS.tiny,
      textDecoration: 'none',
    };

    const PICKER_BADGE_STYLE = {
      flex: '0 0 auto',
      marginLeft: 'auto',
      padding: '0 6px',
      borderRadius: '999px',
      border: '1px solid ' + COLORS.border,
      color: COLORS.secondary,
      font: FONTS.tiny,
    };

    /* Composer chip: 24px tall to sit on the composer's 28px control row without
       pushing it, and it never grows past the space the row has for it. */
    function chipStyle(state) {
      const disabled = state.disabled === true;
      return {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        minWidth: 0,
        maxWidth: 'min(190px, 40vw)',
        height: '24px',
        margin: 0,
        padding: '0 6px',
        boxSizing: 'border-box',
        border: '1px solid ' + COLORS.border,
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        background:
          state.open || state.hovered
            ? 'var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06))'
            : 'transparent',
        color: COLORS.secondary,
        font: FONTS.tiny,
        lineHeight: '18px',
        whiteSpace: 'nowrap',
        cursor: disabled ? 'progress' : 'pointer',
        opacity: disabled ? 0.7 : 1,
        outline: state.focused ? '2px solid ' + COLORS.brand : 'none',
        outlineOffset: '2px',
        appearance: 'none',
        WebkitAppearance: 'none',
      };
    }

    const CHIP_TEXT_STYLE = {
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    };

    /**
     * The floor half of the collapsed badge, in the shell's caption tone. The model seat prints
     * its effort the same way (`_7KE1Ra_triggerEffort`), so the two composer chips read as one
     * family. It gives up width before the preset name does, which is why it alone carries the
     * large `flexShrink`; the trigger's own `gap: 4px` supplies the space between the halves.
     */
    const CHIP_PRECISION_STYLE = {
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      flexShrink: 1000,
      color: COLORS.caption,
    };

    const CHIP_CARET_STYLE = { flex: '0 0 auto', color: COLORS.tertiary, font: FONTS.tiny };

    const CHIP_HINT_STYLE = {
      margin: '2px 4px 0',
      color: COLORS.secondary,
      font: FONTS.tiny,
      whiteSpace: 'normal',
    };

    function chipOptionStyle(state) {
      const disabled = state.disabled === true;
      const selected = state.selected === true;
      /* A precision row carries a second line, so it wraps; a preset row is one line and
         must stay exactly as tall as it shipped. */
      const wrapped = state.wrapped === true;
      /* An endpoint reporting no uptime: still pinnable, so it is drawn
         quieter rather than disabled — hiding the row would hide the only way to pin it. */
      const quiet = state.quiet === true;
      return {
        display: 'flex',
        alignItems: wrapped ? 'flex-start' : 'center',
        justifyContent: 'space-between',
        gap: '8px',
        margin: 0,
        padding: '3px 8px',
        minHeight: '24px',
        boxSizing: 'border-box',
        border: '1px solid transparent',
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        background:
          state.hovered && !disabled
            ? 'var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06))'
            : selected
              ? COLORS.fill
              : 'transparent',
        color: quiet ? COLORS.secondary : COLORS.primary,
        font: selected ? FONTS.smallStrong : FONTS.small,
        lineHeight: '18px',
        textAlign: 'left',
        whiteSpace: wrapped ? 'normal' : 'nowrap',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.55 : quiet ? 0.7 : 1,
        outline: 'none',
        appearance: 'none',
        WebkitAppearance: 'none',
      };
    }

    /*
     * The two-level menu, after the composer model picker: a root pane of full-width cells
     * (label left, the current value in tertiary tone right, a chevron to the drill-in
     * list), and one listbox pane below it. No tab strip: the cells are the navigation.
     */
    const CHIP_PANE_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
      minWidth: 0,
    };
    const CHIP_LIST_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
      minWidth: 0,
    };

    /**
     * One root cell: 34px, full width, label then value then chevron, hover-tinted. A cell a
     * pin owns keeps its height and its anatomy and loses only the affordances — no hover
     * tint, no pointer, a quieter ink — so the row still reads as a value rather than as a
     * control that broke.
     */
    function chipCellStyle(state) {
      const disabled = state.disabled === true;
      const active = !disabled && (state.hovered === true || state.focused === true);
      return {
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        boxSizing: 'border-box',
        width: 'auto',
        minWidth: '100%',
        height: '34px',
        margin: '0',
        padding: '0 8px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-md, 8px)',
        background: active
          ? 'var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06))'
          : 'transparent',
        color: COLORS.primary,
        font: FONTS.small,
        lineHeight: '20px',
        textAlign: 'left',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.55 : 1,
        outline: 'none',
        appearance: 'none',
        WebkitAppearance: 'none',
      };
    }

    const CHIP_CELL_LABEL_STYLE = { flex: '0 0 auto', whiteSpace: 'nowrap' };

    /* The current value, in the tertiary tone the model picker uses for it. */
    const CHIP_CELL_VALUE_STYLE = {
      flex: 'auto',
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      textAlign: 'right',
      color: COLORS.tertiary,
    };

    const CHIP_CELL_CHEVRON_STYLE = { flex: '0 0 auto', color: COLORS.tertiary, font: FONTS.tiny };

    /* The endpoint pane's search box: above the list it filters, one 28px line, drawn with the
       menu's own border and hover tone so it reads as part of the pane rather than as a form
       that wandered in. `appearance: none` drops the UA's search affordances, which would
       otherwise add a second clear button beside the one the Escape key already is. */
    const CHIP_SEARCH_STYLE = {
      boxSizing: 'border-box',
      width: 'auto',
      minWidth: '100%',
      margin: '0 0 2px',
      padding: '0 8px',
      height: '28px',
      border: '1px solid ' + COLORS.border,
      borderRadius: 'var(--dsw-radius-md, 8px)',
      /* Sticky, because the menu is the scroll container: a forty-five row list would
         otherwise scroll the filter out of reach exactly when it is being used. The solid
         layer is what stops rows showing through the pinned line. */
      position: 'sticky',
      top: '0',
      zIndex: 1,
      background: COLORS.layerTwo,
      color: COLORS.primary,
      font: FONTS.small,
      outline: 'none',
      appearance: 'none',
      WebkitAppearance: 'none',
    };

    /* Inline styles cannot carry :focus, so the ring is a state: the border takes the brand
       ink and the soft fill beneath it, which is the same pair the shell's own inputs use. */
    const CHIP_SEARCH_FOCUS_STYLE = {
      borderColor: COLORS.brand,
      boxShadow: '0 0 0 2px ' + COLORS.fill,
    };

    /* A group heading in the endpoint list: a label, not a control, so it is a plain div the
       keyboard's `[role="option"]` walk skips and the pane can still render in one flat run. */
    const CHIP_GROUP_STYLE = {
      margin: '4px 8px 0',
      color: COLORS.secondary,
      font: FONTS.tiny,
      lineHeight: '15px',
      whiteSpace: 'nowrap',
    };

    /* A precision row's second line: the wire levels it admits, so the trade is legible
       before it is chosen rather than after a bill. */
    const CHIP_OPTION_STACK_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '1px',
      minWidth: 0,
      textAlign: 'left',
    };
    const CHIP_OPTION_HINT_STYLE = {
      color: COLORS.secondary,
      font: FONTS.tiny,
      lineHeight: '15px',
      whiteSpace: 'normal',
    };

    function dotStyle(connection) {
      const color =
        connection === 'online'
          ? COLORS.success
          : connection === 'offline'
            ? COLORS.error
            : COLORS.warn;
      return {
        display: 'inline-block',
        flex: '0 0 auto',
        width: '8px',
        height: '8px',
        borderRadius: '50%',
        background: color,
      };
    }

    function sectionStyle() {
      return {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        minWidth: 0,
        paddingTop: '12px',
        borderTop: '1px solid ' + COLORS.border,
      };
    }

    function buttonStyle(state) {
      const disabled = state.disabled === true;
      return {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        margin: 0,
        padding: '3px 10px',
        minHeight: '24px',
        boxSizing: 'border-box',
        border: '1px solid ' + COLORS.borderStrong,
        borderRadius: 'var(--dsw-radius-md, 8px)',
        background:
          state.hovered && !disabled ? 'var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06))' : COLORS.layerTwo,
        color: COLORS.primary,
        font: FONTS.small,
        lineHeight: '18px',
        whiteSpace: 'nowrap',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.55 : 1,
        outline: state.focused ? '2px solid ' + COLORS.brand : 'none',
        outlineOffset: '2px',
        appearance: 'none',
        WebkitAppearance: 'none',
      };
    }

    function selectStyle(state) {
      const disabled = state.disabled === true;
      return {
        margin: 0,
        padding: '2px 6px',
        minHeight: '24px',
        boxSizing: 'border-box',
        border: '1px solid ' + COLORS.borderStrong,
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        background: COLORS.layerTwo,
        color: COLORS.primary,
        font: FONTS.small,
        lineHeight: '18px',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.55 : 1,
        outline: state.focused ? '2px solid ' + COLORS.brand : 'none',
        outlineOffset: '2px',
      };
    }

    function textInputStyle(state) {
      const disabled = state.disabled === true;
      return {
        margin: 0,
        padding: '3px 6px',
        minHeight: '24px',
        boxSizing: 'border-box',
        border: '1px solid ' + COLORS.borderStrong,
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        background: COLORS.layerTwo,
        color: COLORS.primary,
        font: FONTS.small,
        lineHeight: '18px',
        minWidth: '140px',
        opacity: disabled ? 0.55 : 1,
        outline: state.focused ? '2px solid ' + COLORS.brand : 'none',
        outlineOffset: '2px',
      };
    }

    function textAreaStyle(state) {
      const disabled = state.disabled === true;
      return {
        margin: 0,
        padding: '3px 6px',
        boxSizing: 'border-box',
        border: '1px solid ' + COLORS.borderStrong,
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        background: COLORS.layerTwo,
        color: COLORS.primary,
        font: FONTS.small,
        lineHeight: '18px',
        minWidth: '180px',
        minHeight: '54px',
        resize: 'vertical',
        opacity: disabled ? 0.55 : 1,
        outline: state.focused ? '2px solid ' + COLORS.brand : 'none',
        outlineOffset: '2px',
      };
    }

    /* -------------------------------------------------------------- usage styles */

    /*
     * The sidebar spend card and its dialog. Inline styles over the shell's tokens only:
     * the card lives in a narrow column the sidebar owns, so it brings no stylesheet and
     * no class names of its own, and nothing here touches the document root.
     */
    const USAGE_CARD_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      width: '100%',
      minWidth: 0,
      boxSizing: 'border-box',
      border: '1px solid ' + COLORS.border,
      borderRadius: 'var(--dsw-radius-md, 8px)',
      background: COLORS.layerTwo,
      overflow: 'hidden',
    };

    function usageHeaderStyle(state) {
      return {
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        width: '100%',
        margin: 0,
        padding: '4px 8px',
        minHeight: '26px',
        boxSizing: 'border-box',
        border: 0,
        borderRadius: 0,
        background: state.hovered ? COLORS.fill : 'transparent',
        color: COLORS.primary,
        font: FONTS.small,
        lineHeight: '18px',
        textAlign: 'left',
        cursor: 'pointer',
        outline: state.focused ? '2px solid ' + COLORS.brand : 'none',
        outlineOffset: '-2px',
        appearance: 'none',
        WebkitAppearance: 'none',
      };
    }

    const USAGE_CHEVRON_STYLE = { flex: '0 0 auto', color: COLORS.tertiary, font: FONTS.tiny };

    const USAGE_TITLE_STYLE = {
      flex: '1 1 auto',
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      color: COLORS.primary,
      font: FONTS.smallStrong,
    };

    const USAGE_AMOUNT_STYLE = {
      flex: '0 0 auto',
      color: COLORS.primary,
      font: FONTS.smallStrong,
      fontVariantNumeric: 'tabular-nums',
    };

    /* Session-header cost readout: the same compact rhythm as the header icons. */
    const SESSION_COST_CHIP_STYLE = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '5px',
      height: '28px',
      padding: '0 8px',
      borderRadius: 'var(--dsw-radius-sm, 6px)',
      color: COLORS.secondary,
      font: FONTS.small,
      lineHeight: '18px',
      fontVariantNumeric: 'tabular-nums',
      whiteSpace: 'nowrap',
      userSelect: 'none',
      flex: 'none',
    };
    const SESSION_COST_LABEL_STYLE = { color: COLORS.secondary, font: FONTS.tiny };
    const SESSION_COST_AMOUNT_STYLE = {
      color: COLORS.primary,
      font: FONTS.smallStrong,
      fontVariantNumeric: 'tabular-nums',
    };

    /* One quiet line below a completed response, above its action row. */
    const TURN_COST_STYLE = {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '5px',
      color: COLORS.secondary,
      font: FONTS.tiny,
      lineHeight: '18px',
      fontVariantNumeric: 'tabular-nums',
      whiteSpace: 'nowrap',
      userSelect: 'none',
    };
    const TURN_COST_LABEL_STYLE = { color: COLORS.secondary, font: FONTS.tiny };
    const TURN_COST_AMOUNT_STYLE = {
      color: COLORS.primary,
      font: FONTS.tiny,
      fontVariantNumeric: 'tabular-nums',
    };
    function turnCostChipStyle(state) {
      return Object.assign({}, TURN_COST_STYLE, {
        appearance: 'none',
        WebkitAppearance: 'none',
        border: 0,
        margin: 0,
        padding: '1px 4px',
        cursor: 'pointer',
        background: state.open || state.hovered ? COLORS.fill : 'transparent',
        outline: state.focused ? '2px solid ' + COLORS.brand : 'none',
        outlineOffset: '-2px',
      });
    }

    /* Breakdown popover, mounted on document.body so the title cluster cannot clip it. */
    const SESSION_COST_BACKDROP_STYLE = {
      position: 'fixed',
      inset: 0,
      zIndex: 1290,
      background: 'transparent',
    };
    const SESSION_COST_POPOVER_STYLE = {
      position: 'fixed',
      zIndex: 1300,
      display: 'flex',
      flexDirection: 'column',
      gap: '10px',
      width: 'min(360px, calc(100vw - 16px))',
      maxHeight: 'min(70vh, 560px)',
      overflowY: 'auto',
      boxSizing: 'border-box',
      padding: '12px',
      border: '1px solid ' + COLORS.borderStrong,
      borderRadius: 'var(--dsw-radius-lg, 12px)',
      background: COLORS.layerTwo,
      color: COLORS.primary,
      font: FONTS.small,
      boxShadow: 'var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.28))',
    };
    const SESSION_COST_POPOVER_HEAD_STYLE = {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '8px',
    };
    const SESSION_COST_POPOVER_TITLE_STYLE = {
      margin: 0,
      color: COLORS.primary,
      font: FONTS.smallStrong,
    };
    const SESSION_COST_POPOVER_CLOSE_STYLE = {
      appearance: 'none',
      border: 0,
      margin: 0,
      padding: '2px 6px',
      borderRadius: '6px',
      background: 'transparent',
      color: COLORS.secondary,
      cursor: 'pointer',
      font: FONTS.smallStrong,
    };
    const SESSION_COST_POPOVER_SECTION_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '6px',
      paddingTop: '8px',
      borderTop: '1px solid ' + COLORS.border,
    };
    const SESSION_COST_POPOVER_LABEL_STYLE = {
      color: COLORS.secondary,
      font: FONTS.tiny,
      letterSpacing: '0.02em',
    };
    const SESSION_COST_POPOVER_ROW_STYLE = {
      display: 'flex',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: '12px',
      minWidth: 0,
    };
    const SESSION_COST_POPOVER_NAME_STYLE = {
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      color: COLORS.primary,
      font: FONTS.small,
    };
    const SESSION_COST_POPOVER_META_STYLE = {
      color: COLORS.secondary,
      font: FONTS.tiny,
      fontVariantNumeric: 'tabular-nums',
    };
    const SESSION_COST_POPOVER_AMOUNT_STYLE = {
      flex: '0 0 auto',
      color: COLORS.primary,
      font: FONTS.smallStrong,
      fontVariantNumeric: 'tabular-nums',
    };
    const SESSION_COST_POPOVER_NOTE_STYLE = {
      margin: 0,
      color: COLORS.secondary,
      font: FONTS.tiny,
    };

    const USAGE_MODEL_LIST_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '6px',
      margin: 0,
      padding: 0,
      listStyle: 'none',
      minWidth: 0,
    };

    const USAGE_MODEL_HEAD_STYLE = {
      display: 'flex',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: '8px',
      minWidth: 0,
    };

    const USAGE_MODEL_ROW_STYLE = { display: 'flex', flexDirection: 'column', minWidth: 0 };

    const USAGE_MODEL_NAME_STYLE = {
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      color: COLORS.primary,
      font: FONTS.tiny,
    };

    const USAGE_MODEL_COST_STYLE = {
      flex: '0 0 auto',
      color: COLORS.primary,
      font: FONTS.tiny,
      fontVariantNumeric: 'tabular-nums',
    };

    const USAGE_MODEL_TOKENS_STYLE = {
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      color: COLORS.secondary,
      font: FONTS.tiny,
    };

    const USAGE_EMPTY_STYLE = { color: COLORS.secondary, font: FONTS.tiny };

    /* The dialog's tab strip and the ids that tie each tab to the panel below it. */
    const USAGE_TAB_ID_PREFIX = 'usage-tab-';
    const USAGE_TAB_PANEL_ID = 'openrouter-plus-usage-panel';
    const USAGE_TAB_BAR_STYLE = {
      display: 'flex',
      gap: '2px',
      padding: '3px',
      alignSelf: 'flex-start',
      borderRadius: '8px',
      background: COLORS.fill,
      border: '1px solid ' + COLORS.border,
    };
    const USAGE_TAB_PANEL_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      minHeight: '96px',
    };

    /** One tab button: selected reads as a raised surface, not a colour-only signal. */
    const usageTabStyle = (active) => ({
      appearance: 'none',
      border: 0,
      margin: 0,
      padding: '4px 10px',
      borderRadius: '6px',
      cursor: 'pointer',
      font: active ? FONTS.smallStrong : FONTS.small,
      color: active ? COLORS.primary : COLORS.secondary,
      background: active ? COLORS.layerTwo : 'transparent',
      boxShadow: active ? '0 1px 2px rgba(0, 0, 0, 0.12)' : 'none',
    });

    /*
     * The dialog: a fixed overlay drawn inline. Nothing above the card creates a containing
     * block (the sidebar sets no transform), so `fixed` still means the viewport and the
     * backdrop covers the whole app without a portal.
     */
    const USAGE_OVERLAY_STYLE = {
      position: 'fixed',
      inset: 0,
      zIndex: 1200,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '16px',
      boxSizing: 'border-box',
      background: COLORS.mask,
    };

    const USAGE_DIALOG_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '12px',
      width: 'min(760px, 100%)',
      maxHeight: '85vh',
      boxSizing: 'border-box',
      padding: '16px',
      overflow: 'auto',
      outline: 'none',
      border: '1px solid ' + COLORS.borderStrong,
      borderRadius: 'var(--dsw-radius-lg, 12px)',
      background: COLORS.layerTwo,
      boxShadow: 'var(--dsw-elevation-prominent, 0 12px 32px rgba(0, 0, 0, 0.28))',
      color: COLORS.primary,
      font: FONTS.body,
      textAlign: 'left',
    };

    const USAGE_DIALOG_HEAD_STYLE = {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '12px',
      minWidth: 0,
    };

    const USAGE_DIALOG_TITLE_STYLE = { margin: 0, color: COLORS.primary, font: FONTS.metric };

    const USAGE_SECTION_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '6px',
      minWidth: 0,
      paddingTop: '10px',
      borderTop: '1px solid ' + COLORS.border,
    };

    const USAGE_TIER_LIST_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
      margin: 0,
      padding: 0,
      listStyle: 'none',
      minWidth: 0,
    };

    const USAGE_TIER_ROW_STYLE = {
      display: 'flex',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: '10px',
      minWidth: 0,
    };

    const USAGE_TIER_LABEL_STYLE = {
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      color: COLORS.primary,
      font: FONTS.small,
    };

    const USAGE_TIER_META_STYLE = { flex: '0 0 auto', marginRight: 'auto', color: COLORS.secondary, font: FONTS.tiny };

    const USAGE_TIER_COST_STYLE = {
      flex: '0 0 auto',
      color: COLORS.primary,
      font: FONTS.small,
      fontVariantNumeric: 'tabular-nums',
    };

    /* Nine columns do not fit a phone; the dialog scrolls sideways rather than hiding a
       column, because every one of them is evidence about a bill. */
    const USAGE_TABLE_SCROLL_STYLE = { maxWidth: '100%', overflowX: 'auto' };
    const USAGE_TABLE_STYLE = { width: '100%', minWidth: '680px', borderCollapse: 'collapse' };

    const USAGE_RAW_STYLE = {
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
      gap: '6px 16px',
      minWidth: 0,
      padding: '8px',
      borderTop: '1px solid ' + COLORS.border,
    };

    const USAGE_RAW_LABEL_STYLE = { color: COLORS.secondary, font: FONTS.tiny };
    const USAGE_RAW_VALUE_STYLE = { color: COLORS.primary, font: FONTS.small, overflowWrap: 'anywhere' };
    const USAGE_RAW_HEADING_STYLE = {
      gridColumn: '1 / -1',
      color: COLORS.primary,
      font: FONTS.smallStrong,
      paddingTop: '2px',
    };
    const USAGE_RAW_NOTE_STYLE = { gridColumn: '1 / -1', margin: 0, color: COLORS.secondary, font: FONTS.tiny };

    /*
     * The row disclosure. No hover state: it is one button per row of a fifty-row table, and
     * the UA focus ring is left alone so keyboard focus is visible without tracking it.
     */
    const USAGE_TRIGGER_STYLE = {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '18px',
      height: '18px',
      margin: 0,
      padding: 0,
      border: 0,
      borderRadius: 'var(--dsw-radius-sm, 6px)',
      background: 'transparent',
      color: COLORS.secondary,
      font: FONTS.tiny,
      lineHeight: '18px',
      cursor: 'pointer',
      appearance: 'none',
      WebkitAppearance: 'none',
    };

    const USAGE_TOGGLE_STYLE = {
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      minWidth: 0,
      color: COLORS.primary,
      font: FONTS.small,
      cursor: 'pointer',
    };

    const USAGE_TOGGLE_ROW_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
      minWidth: 0,
      paddingTop: '4px',
    };

    /* The five fact checkboxes in one wrap-friendly row: they are one vocabulary for the
       row, not five independent settings, so they read as a single control. */
    const FACTS_ROW_STYLE = {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '4px 16px',
      minWidth: 0,
      paddingTop: '4px',
    };

    /* One tool's parameter fields, indented under the tool's own row. */
    const TOOL_PARAMS_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      gap: '4px',
      minWidth: 0,
      padding: '2px 0 8px 22px',
    };

    const TOOL_PARAM_ROW_STYLE = {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '4px 8px',
      minWidth: 0,
    };

    /* ------------------------------------------------------------------ components */

    /**
     * Error boundary around the whole page. The host also guards slot entries, but this
     * boundary keeps any render failure inside the page and shows a localized note.
     */
    class PageBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { failed: false };
      }

      static getDerivedStateFromError() {
        return { failed: true };
      }

      componentDidCatch(error, info) {
        try {
          if (typeof console !== 'undefined' && typeof console.error === 'function') {
            console.error('[dsh-openrouter-plus] settings page render failed', error, info);
          }
        } catch (ignored) {
          /* logging must never throw out of an error boundary */
        }
      }

      render() {
        if (this.state.failed !== true) return this.props.children;
        const t = this.props.t;
        return h(
          'section',
          { 'aria-label': t('card.regionAria'), style: PAGE_STYLE },
          h('h2', { style: TITLE_STYLE }, t('card.title')),
          h('p', { role: 'alert', style: ALERT_STYLE }, t('error.render')),
        );
      }
    }

    /** Secondary-style button with a real focus outline (inline styles cannot use :focus). */
    /** Native select styled like the page's secondary controls. */
    function TierSelect(props) {
      const [focused, setFocused] = React.useState(false);
      const disabled = props.disabled === true;
      return h(
        'select',
        {
          value: props.value,
          disabled: disabled,
          'aria-label': props.ariaLabel,
          onChange: (event) => {
            if (!disabled) props.onChange(event.target.value);
          },
          onFocus: () => setFocused(true),
          onBlur: () => setFocused(false),
          style: selectStyle({ focused: focused, disabled: disabled }),
        },
        props.options.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
      );
    }

    function ActionButton(props) {
      const [hovered, setHovered] = React.useState(false);
      const [focused, setFocused] = React.useState(false);
      const disabled = props.disabled === true;
      return h(
        'button',
        {
          type: 'button',
          disabled: disabled,
          title: props.title,
          'aria-label': props.ariaLabel,
          onClick: disabled ? undefined : props.onClick,
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
          onFocus: () => setFocused(true),
          onBlur: () => setFocused(false),
          style: buttonStyle({ hovered: hovered, focused: focused, disabled: disabled }),
        },
        props.label,
      );
    }

    /**
     * The two settings rows that carry the profile precision floor, or null when the Host
     * predates the preference. It reads only its arguments and returns elements, which is what
     * lets the suite execute the row for a floor other than `any` without a browser: the
     * "wire levels" line is the one a bare identifier once broke in exactly this scope.
     */
    function precisionDefaultControls(t, view) {
      const table = isPlainObject(view) && isPlainObject(view.table) ? view.table : null;
      if (table === null || !isPlainObject(table.default)) return null;
      const busy = view.busy === true;
      const onChange = typeof view.onChange === 'function' ? view.onChange : () => {};
      const floor = precisionFloorOf(table.default.floor);
      const includeUnknown =
        typeof table.default.includeUnknown === 'boolean'
          ? table.default.includeUnknown
          : precisionIncludeUnknownDefault(floor);
      const floors = precisionFloorList(table.floors);
      const levels =
        floor === 'any'
          ? t('precision.row.any.hint')
          : t('precision.wireLevels', { levels: PRECISION_WIRE_LEVELS[floor].join(', ') });
      return {
        choice: h(
          'div',
          { key: 'precision-default', style: ROW_STYLE },
          h(
            'div',
            { style: ROW_INFO_STYLE },
            h('span', { style: SUB_LABEL_STYLE }, t('providers.defaultPrecisionCaption')),
            h('span', { style: HINT_STYLE }, t('providers.defaultPrecisionHint')),
            h('span', { style: HINT_STYLE }, levels),
          ),
          h(
            'div',
            { style: ROW_CONTROL_STYLE },
            h(TierSelect, {
              value: floor,
              options: floors.map((id) => ({
                value: id,
                label: t('precision.row.' + id),
              })),
              ariaLabel: t('providers.defaultPrecisionAria'),
              disabled: busy,
              onChange: (id) =>
                onChange({
                  floor: id,
                  includeUnknown: precisionIncludeUnknownDefault(id),
                }),
            }),
          ),
        ),
        unknown: h(
          'div',
          { key: 'precision-unknown', style: ROW_STYLE },
          h(
            'div',
            { style: ROW_INFO_STYLE },
            h(
              'label',
              { style: USAGE_TOGGLE_STYLE },
              h('input', {
                type: 'checkbox',
                checked: floor === 'any' ? false : includeUnknown,
                disabled: busy || floor === 'any',
                onChange: (event) =>
                  onChange({ floor: floor, includeUnknown: event.target.checked }),
              }),
              h('span', null, t('providers.defaultPrecisionUnknown')),
            ),
            h('span', { style: HINT_STYLE }, t('providers.defaultPrecisionUnknownHint')),
          ),
          h('div', { style: ROW_CONTROL_STYLE }),
        ),
      };
    }

    /**
     * One parameter control for the Server tools tab, from the tool's JSON schema.
     * Pure: the caller owns the draft and the raw text of list/JSON fields.
     */
    function toolParamControl(t, tool, field, value, raw, busy, onChange, onRawChange) {
      const ariaLabel = t('tools.paramAria', { name: tool.name, param: field.key });
      if (field.kind === 'enum') {
        return h(TierSelect, {
          value: value === undefined || value === null ? '' : String(value),
          options: [{ value: '', label: t('tools.param.default') }].concat(
            field.options.map((option) => ({ value: option, label: option })),
          ),
          ariaLabel: ariaLabel,
          disabled: busy,
          onChange: (next) => onChange(next === '' ? undefined : next),
        });
      }
      if (field.kind === 'boolean') {
        return h('input', {
          type: 'checkbox',
          checked: value === true,
          'aria-label': ariaLabel,
          disabled: busy,
          onChange: (event) => onChange(event.target.checked ? true : undefined),
        });
      }
      if (field.kind === 'number') {
        return h('input', {
          type: 'number',
          value: value === undefined || value === null ? '' : String(value),
          min: field.min === null ? undefined : field.min,
          max: field.max === null ? undefined : field.max,
          step: field.integer ? 1 : 'any',
          'aria-label': ariaLabel,
          disabled: busy,
          placeholder: t('tools.param.default'),
          onChange: (event) => {
            const text = event.target.value;
            if (text === '') {
              onChange(undefined);
              return;
            }
            const number = Number(text);
            if (Number.isFinite(number)) onChange(number);
          },
          style: textInputStyle({ focused: false, disabled: busy }),
        });
      }
      if (field.kind === 'list' || field.kind === 'json') {
        const shared = {
          value: raw === undefined ? '' : raw,
          'aria-label': ariaLabel,
          disabled: busy,
          placeholder: field.kind === 'list' ? t('tools.param.listPlaceholder') : t('tools.param.jsonPlaceholder'),
          onChange: (event) => onRawChange(event.target.value),
        };
        return field.kind === 'list'
          ? h('input', Object.assign({ type: 'text' }, shared, { style: textInputStyle({ focused: false, disabled: busy }) }))
          : h('textarea', Object.assign({ rows: 3 }, shared, { style: textAreaStyle({ focused: false, disabled: busy }) }));
      }
      return h('input', {
        type: 'text',
        value: toolParamText(value),
        'aria-label': ariaLabel,
        disabled: busy,
        placeholder: t('tools.param.default'),
        onChange: (event) => onChange(event.target.value === '' ? undefined : event.target.value),
        style: textInputStyle({ focused: false, disabled: busy }),
      });
    }

    /**
     * The Server tools tab's rows: one per catalog tool, with its default checkbox and
     * its schema-driven parameter fields. Pure: the panel owns the draft and the raw
     * text of list/JSON fields, and passes its setters in.
     */
    function serverToolsRows(t, view) {
      const known = isPlainObject(view) ? view : {};
      const data = isPlainObject(known.data) ? known.data : { catalog: [], catalogError: '' };
      const draft = isPlainObject(known.draft) ? known.draft : { default: [], parameters: {} };
      const rawText = isPlainObject(known.rawText) ? known.rawText : {};
      const busy = known.busy === true;
      const setDefault = typeof known.setDefault === 'function' ? known.setDefault : () => {};
      const setParam = typeof known.setParam === 'function' ? known.setParam : () => {};
      const setRaw = typeof known.setRaw === 'function' ? known.setRaw : () => {};
      const rows = [];
      if (data.catalog.length === 0) {
        rows.push(
          h(
            'p',
            { key: 'empty', style: data.catalogError !== '' ? WARN_HINT_STYLE : HINT_STYLE },
            data.catalogError !== ''
              ? t('tools.catalogError', { message: data.catalogError })
              : t('tools.catalogEmpty'),
          ),
        );
        if (data.catalogError !== '') {
          rows.push(h('p', { key: 'nokey', style: HINT_STYLE }, t('tools.noKey')));
        }
      }
      for (const tool of data.catalog) {
        const enabled = draft.default.includes(tool.id);
        const fields = toolParamFields(tool.parametersSchema);
        const values = draft.parameters[tool.id] ?? {};
        const apiBadges = tool.supportedApiFormats.map((format) => t('tools.api.' + format)).join(' \u00b7 ');
        rows.push(
          h(
            'div',
            { key: tool.id, style: ROW_STYLE },
            h(
              'div',
              { style: ROW_INFO_STYLE },
              h(
                'label',
                { style: USAGE_TOGGLE_STYLE },
                h('input', {
                  type: 'checkbox',
                  checked: enabled,
                  'aria-label': t('tools.enabledAria', { name: tool.name }),
                  disabled: busy,
                  onChange: (event) => setDefault(tool.id, event.target.checked),
                }),
                h('span', { style: SUB_LABEL_STYLE }, tool.name),
              ),
              tool.summary !== '' ? h('span', { style: HINT_STYLE }, tool.summary) : null,
              apiBadges !== '' ? h('span', { style: HINT_STYLE }, apiBadges) : null,
              tool.docsUrl !== ''
                ? h(
                    'a',
                    {
                      href: tool.docsUrl,
                      target: '_blank',
                      rel: 'noreferrer',
                      style: { color: COLORS.brand, font: FONTS.small },
                    },
                    t('tools.docs'),
                  )
                : null,
            ),
            h('div', { style: ROW_CONTROL_STYLE }),
          ),
        );
        if (fields.length > 0) {
          rows.push(
            h(
              'div',
              { key: tool.id + ':params', style: TOOL_PARAMS_STYLE },
              h('span', { style: SUB_LABEL_STYLE }, t('tools.paramsCaption')),
              fields.map((field) =>
                h(
                  'label',
                  { key: field.key, style: TOOL_PARAM_ROW_STYLE },
                  h('span', { style: HINT_STYLE }, field.key),
                  toolParamControl(
                    t,
                    tool,
                    field,
                    values[field.key],
                    rawText[tool.id + ':' + field.key],
                    busy,
                    (value) => setParam(tool.id, field.key, value),
                    (text) => setRaw(tool.id, field.key, text),
                  ),
                ),
              ),
            ),
          );
        }
      }
      return rows;
    }

    /**
     * The Server tools tab: the catalog OpenRouter publishes, the profile default set,
     * and each tool's parameters. The catalog is read from the Host (`/server-tools`),
     * which reads it from the upstream and caches it; a failed read leaves the saved
     * preference untouched and says why.
     */
    function ServerToolsPanel(props) {
      const t = props.t;
      const [toolsProvider, setToolsProvider] = React.useState(PROVIDER_OPENROUTER);
      const [state, setState] = React.useState({ status: 'loading', data: null, error: '' });
      const [draft, setDraft] = React.useState({ default: [], parameters: {} });
      const [rawText, setRawText] = React.useState({});
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [refreshKey, setRefreshKey] = React.useState(0);
      const forceRefreshRef = React.useRef(false);
      const mountedRef = React.useRef(true);
      const noticeTimerRef = React.useRef(null);
      const actionRef = React.useRef(null);

      React.useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
          if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
          if (actionRef.current !== null) {
            try {
              actionRef.current.abort();
            } catch (exception) {
              /* already settled */
            }
            actionRef.current = null;
          }
        };
      }, []);

      const seed = (data) => {
        const next = normalizeServerToolsDraft({ default: data.default, parameters: data.parameters }, data.provider);
        setDraft(next);
        const raw = {};
        for (const tool of data.catalog) {
          const fields = toolParamFields(tool.parametersSchema);
          for (const field of fields) {
            if (field.kind !== 'list' && field.kind !== 'json') continue;
            const value = next.parameters[tool.id] === undefined ? undefined : next.parameters[tool.id][field.key];
            if (field.kind === 'list') {
              raw[tool.id + ':' + field.key] = Array.isArray(value) ? value.join(', ') : '';
            } else {
              raw[tool.id + ':' + field.key] = value === undefined ? '' : JSON.stringify(value, null, 2);
            }
          }
        }
        setRawText(raw);
      };

      React.useEffect(() => {
        const controller = new AbortController();
        let cancelled = false;
        const force = forceRefreshRef.current === true;
        forceRefreshRef.current = false;
        setState((current) => ({
          status: current.data === null || current.data.provider !== toolsProvider ? 'loading' : 'ready',
          data: current.data !== null && current.data.provider === toolsProvider ? current.data : null,
          error: '',
        }));
        void (async () => {
          try {
            const response = await fetch(
              controlUrl('/server-tools') + toolsQuery('', toolsProvider) + (force ? '&refresh=1' : ''),
              {
                method: 'GET',
                mode: 'cors',
                cache: 'no-store',
                headers: { accept: 'application/json' },
                signal: controller.signal,
              },
            );
            const payload = await readJsonSafe(response);
            if (!response.ok) {
              throw new Error(
                controlErrorMessage(payload, t('error.http', { status: String(response.status) })),
              );
            }
            const data = normalizeToolsState(payload, toolsProvider);
            if (data === null) throw new Error(t('error.badTargets'));
            if (cancelled || !mountedRef.current) return;
            setState({ status: 'ready', data: data, error: '' });
            seed(data);
          } catch (exception) {
            if (cancelled || !mountedRef.current) return;
            if (exception && exception.name === 'AbortError') return;
            setState({ status: 'error', data: null, error: errorMessage(t, exception) });
          }
        })();
        return () => {
          cancelled = true;
          try {
            controller.abort();
          } catch (exception) {
            /* already settled */
          }
        };
      }, [refreshKey, toolsProvider]);

      const refreshCatalog = () => {
        if (busy) return;
        forceRefreshRef.current = true;
        setError('');
        setRefreshKey((key) => key + 1);
      };

      const setDefault = (id, enabled) => {
        setDraft((current) => ({
          ...current,
          default: enabled
            ? current.default.includes(id) ? current.default : current.default.concat(id)
            : current.default.filter((entry) => entry !== id),
        }));
      };

      const setParam = (toolId, key, value) => {
        setDraft((current) => {
          const parameters = { ...current.parameters };
          const toolParams = { ...(parameters[toolId] ?? {}) };
          if (value === undefined) delete toolParams[key];
          else toolParams[key] = value;
          if (Object.keys(toolParams).length === 0) delete parameters[toolId];
          else parameters[toolId] = toolParams;
          return { ...current, parameters: parameters };
        });
      };

      const setRaw = (toolId, key, text) => {
        setRawText((current) => ({ ...current, [toolId + ':' + key]: text }));
      };

      const save = () => {
        if (busy || state.data === null) return;
        setError('');
        setNotice('');
        const parameters = {};
        for (const [toolId, values] of Object.entries(draft.parameters)) {
          const tool = state.data.catalog.find((candidate) => candidate.id === toolId);
          const fields = tool === undefined ? [] : toolParamFields(tool.parametersSchema);
          const next = { ...values };
          for (const field of fields) {
            if (field.kind !== 'list' && field.kind !== 'json') continue;
            const raw = rawText[toolId + ':' + field.key];
            if (raw === undefined) continue;
            const text = stringValue(raw).trim();
            if (text === '') {
              delete next[field.key];
              continue;
            }
            if (field.kind === 'list') {
              const list = toolParamList(text);
              if (list.length === 0) delete next[field.key];
              else next[field.key] = list;
              continue;
            }
            try {
              next[field.key] = JSON.parse(text);
            } catch (exception) {
              setError(t('tools.param.invalidJson', { field: toolId + '.' + field.key }));
              return;
            }
          }
          if (Object.keys(next).length > 0) parameters[toolId] = next;
        }
        const body = toolsConfigBody(toolsProvider, { default: draft.default, parameters: parameters });
        const controller = new AbortController();
        actionRef.current = controller;
        setBusy(true);
        void (async () => {
          let failure = '';
          try {
            const response = await fetch(controlUrl('/server-tools/config'), {
              method: 'POST',
              mode: 'cors',
              cache: 'no-store',
              headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                'x-oorp-client': CLIENT_HEADER,
              },
              body: JSON.stringify(body),
              signal: controller.signal,
            });
            const payload = await readJsonSafe(response);
            if (!response.ok) {
              throw new Error(
                controlErrorMessage(payload, t('error.http', { status: String(response.status) })),
              );
            }
          } catch (exception) {
            if (exception && exception.name === 'AbortError') return;
            failure = errorMessage(t, exception);
          }
          /* The write reloads the plugin, so the POST's answer can be cut. Re-read the
             truth, retrying while the listener rebinds: a landed write is a success even
             when the response never arrived. */
          let landed = null;
          for (let attempt = 0; attempt < 6 && landed === null; attempt += 1) {
            try {
              const response = await fetch(controlUrl('/server-tools') + toolsQuery('', toolsProvider), {
                method: 'GET',
                mode: 'cors',
                cache: 'no-store',
                headers: { accept: 'application/json' },
                signal: controller.signal,
              });
              const payload = await readJsonSafe(response);
              if (response.ok) landed = normalizeToolsState(payload, toolsProvider);
            } catch (exception) {
              if (exception && exception.name === 'AbortError') break;
            }
            if (landed === null) {
              await new Promise((resolve) => setTimeout(resolve, 500));
            }
          }
          if (!mountedRef.current) return;
          setBusy(false);
          if (actionRef.current === controller) actionRef.current = null;
          if (landed !== null) {
            setState({ status: 'ready', data: landed, error: '' });
            seed(landed);
            const sameDefault = JSON.stringify(landed.default) === JSON.stringify(body.serverTools.default);
            const sameParams = JSON.stringify(landed.parameters) === JSON.stringify(parameters);
            if (sameDefault && sameParams) failure = '';
          }
          if (failure !== '') {
            setError(t('tools.saveFailed', { message: failure }));
            return;
          }
          setNotice(t('tools.noticeSaved'));
          if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
          noticeTimerRef.current = setTimeout(() => {
            noticeTimerRef.current = null;
            if (mountedRef.current) setNotice('');
          }, NOTICE_MS);
        })();
      };

      const data = state.data;
      const section = (body) =>
        h(
          'section',
          { style: sectionStyle() },
           h('h4', { style: H4_STYLE }, t('tools.section.caption')),
           h('p', { style: HINT_STYLE }, t('tools.section.hint')),
           h('label', null, t('provider.kind'), ' ', h('select', {
             value: toolsProvider, disabled: busy,
             onChange: (event) => { setState({ status: 'loading', data: null, error: '' }); setError(''); setNotice(''); setToolsProvider(event.target.value); },
           }, h('option', { value: PROVIDER_OPENROUTER }, t('provider.kind.openrouter')),
              h('option', { value: PROVIDER_ROUTERPLUS }, t('provider.kind.routerplus')))),
           body,
         );

      if (data === null) {
        if (state.status === 'error') {
          return section(
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
              h('p', { role: 'alert', style: ALERT_STYLE }, t('tools.catalogError', { message: state.error })),
              h('div', null, h(ActionButton, { label: t('tools.refresh'), onClick: refreshCatalog })),
            ),
          );
        }
        return section(h('p', { style: HINT_STYLE }, t('tools.loading')));
      }

      const rows = serverToolsRows(t, { data: data, draft: draft, rawText: rawText, busy: busy, setDefault: setDefault, setParam: setParam, setRaw: setRaw });

      return section(
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
          rows,
          error !== '' ? h('p', { role: 'alert', style: ALERT_STYLE }, error) : null,
          notice !== '' ? h('p', { role: 'status', 'aria-live': 'polite', style: NOTICE_STYLE }, notice) : null,
          h(
            'div',
            { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', paddingTop: '8px' } },
            h(ActionButton, {
              label: busy ? t('tools.saving') : t('tools.save'),
              ariaLabel: t('tools.save'),
              disabled: busy,
              onClick: save,
            }),
            h(ActionButton, {
              label: t('tools.refresh'),
              ariaLabel: t('tools.refresh'),
              disabled: busy,
              onClick: refreshCatalog,
            }),
          ),
        ),
      );
    }

    /**
     * Which page chrome this seat draws.
     *
     * The same body answers two seats, and the frames around them are not the same height.
     * `settings.section` renders our page alone in the content column — the Settings shell
     * supplies no copy of its own — so the title and the one-line intro have to come from
     * here. `plugins.bundle.config` renders *inside* the bundle's Plugins page, which already
     * draws the package title, its version and its `package.json` description above the body;
     * repeating either would print "OpenRouter Plus" twice and say the same thing twice.
     *
     * Everything else — status, the relay/upstream line, mounts, counters, routes — is
     * identical in both seats, and that is the point of registering one body in two places.
     */
    function pageChrome(seat) {
      const inPlugins = seat === 'plugins';
      return { title: !inPlugins, intro: !inPlugins };
    }

    /* --------------------------------------------------- the last answer this tab read */

    /**
     * The last '/status' body and '/provider-facts' answer this tab managed to read.
     *
     * The page is usually opened over a Session that is still streaming, and a tab under
     * that load can miss its first read: the request is aborted at the timeout, `snapshot`
     * stays null, and the operator is shown a header and nothing else — no mounts, no
     * routes, no display controls, and nothing but the banner to retry from. The last
     * answer is therefore kept in `sessionStorage` and painted on mount while the first
     * poll is in flight; the poll replaces it as soon as one lands.
     *
     * Nothing is trusted on the way back in. The cached status body goes through the same
     * normaliser the wire answer does, and the cached facts through the same payload
     * reader, so a tab reopened on an older Host cannot paint a shape this build does not
     * understand. A store that is absent, full or forbidden is not an error: the page then
     * waits for the poll, which is exactly what it did before.
     */
    const STORAGE_STATUS_KEY = 'openrouter-plus.cached-status';
    const STORAGE_FACTS_KEY = 'openrouter-plus.cached-facts';
    /* Which tab this tab last read. Not a paint, but the same budget: opening Settings
       from a deep link to one switch should not always land on Overview. */
    const STORAGE_TAB_KEY = 'openrouter-plus.settings-tab';

    /** `sessionStorage` when the page may use it, else null. */
    function cacheStorage() {
      try {
        const storage = globalThis.sessionStorage;
        if (storage === undefined || storage === null) return null;
        return typeof storage.getItem === 'function' && typeof storage.setItem === 'function'
          ? storage
          : null;
      } catch (error) {
        /* A blocked storage throws on the property read itself. */
        return null;
      }
    }

    /** One cached body, or null when it is absent or unreadable. */
    function readCachedBody(key) {
      const storage = cacheStorage();
      if (storage === null) return null;
      try {
        const text = storage.getItem(key);
        if (typeof text !== 'string' || text === '') return null;
        const parsed = JSON.parse(text);
        return isPlainObject(parsed) ? parsed.body : null;
      } catch (error) {
        return null;
      }
    }

    /** Keep one body for the next mount. A refused write is not an error. */
    function writeCachedBody(key, body) {
      const storage = cacheStorage();
      if (storage === null) return false;
      try {
        storage.setItem(key, JSON.stringify({ body: body }));
        return true;
      } catch (error) {
        /* Full, or forbidden between the two calls: the poll is the fallback either way. */
        return false;
      }
    }

    /** The last /status body, normalised, or null. */
    function readCachedStatus() {
      return normalizeStatusPayload(readCachedBody(STORAGE_STATUS_KEY));
    }

    /** Keep the wire body behind the last successful status read. */
    function writeCachedStatus(payload) {
      return writeCachedBody(STORAGE_STATUS_KEY, payload);
    }

    /** The last /provider-facts answer as { facts, sort }, or null. */
    function readCachedFacts() {
      const body = readCachedBody(STORAGE_FACTS_KEY);
      if (!isPlainObject(body)) return null;
      const facts = normalizeProviderFactsPayload({ ok: true, providerFacts: body.facts });
      return facts === null ? null : { facts: facts, sort: body.sort === true };
    }

    /** Keep one /provider-facts answer for the next mount. */
    function writeCachedFacts(facts, sort) {
      return writeCachedBody(STORAGE_FACTS_KEY, { facts: facts, sort: sort === true });
    }

    /** Forget the cached facts: the Host has just said the route is not there. */
    function clearCachedFacts() {
      const storage = cacheStorage();
      if (storage === null) return false;
      try {
        storage.removeItem(STORAGE_FACTS_KEY);
        return true;
      } catch (error) {
        return false;
      }
    }

    /** The tab this tab last read, or Overview on a fresh page or an unknown id. */
    function readCachedTab() {
      const storage = cacheStorage();
      if (storage === null) return 'overview';
      try {
        const value = storage.getItem(STORAGE_TAB_KEY);
        return SETTINGS_TAB_IDS.includes(value) ? value : 'overview';
      } catch (error) {
        return 'overview';
      }
    }

    /** Remember the open tab for the next mount. A refused write is not an error. */
    function writeCachedTab(id) {
      if (!SETTINGS_TAB_IDS.includes(id)) return false;
      const storage = cacheStorage();
      if (storage === null) return false;
      try {
        storage.setItem(STORAGE_TAB_KEY, id);
        return true;
      } catch (error) {
        return false;
      }
    }

    /**
     * The page body. Everything stateful lives here so the slot wrapper stays trivial and
     * unmounting the slot tears down every timer, fetch and listener this page owns.
     */
    function PageBody(props) {
      const t = props.t;
      const chrome = pageChrome(props.seat);

      /* One base, because the control API is mounted on this page's own origin. */
      const origin = CONTROL_BASE;
      const [connection, setConnection] = React.useState('checking');
      /* Painted from the last answer this tab read, before the first poll completes: a tab
         that is streaming a reply can miss that read entirely, and a page that draws
         nothing until it lands is a page that shows an operator nothing at all. The poll
         replaces these numbers as soon as one of its own lands. */
      const [snapshot, setSnapshot] = React.useState(readCachedStatus);
      /* One tab at a time. The open tab is remembered beside the cached paint, so a
         reader who comes back to flip one switch lands where they left off. */
      const [activeTab, setActiveTab] = React.useState(readCachedTab);
      const [statusError, setStatusError] = React.useState('');
      const [refreshKey, setRefreshKey] = React.useState(0);
      const [targets, setTargets] = React.useState({ status: 'idle', data: null, error: '' });
      const [targetsKey, setTargetsKey] = React.useState(0);
      const [busy, setBusy] = React.useState(null);
      const [actionError, setActionError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [copyState, setCopyState] = React.useState(null);
      /* The sidebar card's switch is reported by `/status`, but its write reloads the plugin:
         the click's value is held here until the relay reports it back, so the checkbox does
         not appear to bounce while the reload settles. */
      const [widgetPending, setWidgetPending] = React.useState(null);
      const [widgetError, setWidgetError] = React.useState('');
      /* The user-tracking switch is a config write too, so it holds the same optimistic
         value and its own error line: the click must not bounce while the plugin reloads. */
      const [userTrackingPending, setUserTrackingPending] = React.useState(null);
      const [userTrackingError, setUserTrackingError] = React.useState('');

      /* The provider-list vocabulary: what the Host reports, and the edit staged against it.
         Staged rather than one write per click because a config write re-applies the plugin
         and rebinds the relay — five checkboxes must cost one reload, not five. `null` while
         nothing is staged and while an older Host has no such route (no control is drawn for
         a preference that could not be saved). */
      /* The facts this tab saw last are the first paint too, for the same reason: a read
         cut by the timeout must not take the controls off the page that draws them.
         `null` still means "this Host has never answered", which is what withdraws them. */
      const factsSeedRef = React.useRef(null);
      if (factsSeedRef.current === null) factsSeedRef.current = { cache: readCachedFacts() };
      const factsSeed = factsSeedRef.current.cache;
      const [providerFacts, setProviderFacts] = React.useState(factsSeed === null ? null : factsSeed.facts);
      /* Whether this Host's answer carries the sort at all. The relay writes the whole
         normalised object, so a Host from before the setting simply omits the key — and a
         control whose write would be dropped is not offered, the same rule the whole section
         followed before it existed. */
      const [sortSupported, setSortSupported] = React.useState(factsSeed === null ? false : factsSeed.sort);
      const [factsDraft, setFactsDraft] = React.useState(null);
      const [factsBusy, setFactsBusy] = React.useState(false);
      const [factsError, setFactsError] = React.useState('');
      const [factsNotice, setFactsNotice] = React.useState('');

      const mountedRef = React.useRef(true);
      const busyRef = React.useRef(null);
      const actionControllerRef = React.useRef(null);
      const noticeTimerRef = React.useRef(null);
      const copyTimerRef = React.useRef(null);
      const widgetTimerRef = React.useRef(null);
      const userTrackingTimerRef = React.useRef(null);
      const factsRetryRef = React.useRef(null);
      /* The poll and the facts read are mount-scoped, so both read `t` and the current facts
         through refs and keep their effect dependencies about the data. The page is handed
         one bound `t` for the plugin's lifetime today, so this changes nothing now; it keeps
         the poll independent of prop identity if a seat ever passes a per-render one. */
      const tRef = React.useRef(t);
      tRef.current = t;
      const providerFactsRef = React.useRef(providerFacts);
      providerFactsRef.current = providerFacts;

      /* Track mount state and clear every owned timer/request on unmount. */
      React.useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
        };
      }, []);

      React.useEffect(() => {
        return () => {
          busyRef.current = null;
          if (actionControllerRef.current !== null) {
            try {
              actionControllerRef.current.abort();
            } catch (error) {
              /* already settled */
            }
            actionControllerRef.current = null;
          }
          if (noticeTimerRef.current !== null) {
            clearTimeout(noticeTimerRef.current);
            noticeTimerRef.current = null;
          }
          if (copyTimerRef.current !== null) {
            clearTimeout(copyTimerRef.current);
            copyTimerRef.current = null;
          }
          if (widgetTimerRef.current !== null) {
            clearTimeout(widgetTimerRef.current);
            widgetTimerRef.current = null;
          }
          if (userTrackingTimerRef.current !== null) {
            clearTimeout(userTrackingTimerRef.current);
            userTrackingTimerRef.current = null;
          }
          if (factsRetryRef.current !== null) {
            clearTimeout(factsRetryRef.current);
            factsRetryRef.current = null;
          }
        };
      }, []);

      /*
       * Status polling: one request, then a chained setTimeout (never setInterval) so a
       * slow relay cannot queue overlapping probes. A failed status fetch probes the
       * documented fallback ports via /health; when a different port answers, the page
       * switches origin and this effect re-runs immediately at the new origin.
       */
      React.useEffect(() => {
        let cancelled = false;
        let pollTimer = null;
        const controllers = new Set();

        const abortAll = () => {
          for (const controller of controllers) {
            try {
              controller.abort();
            } catch (error) {
              /* already settled */
            }
          }
          controllers.clear();
        };

        const request = async (url, timeoutMs, init) => {
          const controller = new AbortController();
          controllers.add(controller);
          let timeoutTimer = null;
          try {
            timeoutTimer = setTimeout(() => {
              try {
                controller.abort();
              } catch (error) {
                /* already settled */
              }
            }, timeoutMs);
            return await fetch(url, Object.assign({}, init, { signal: controller.signal }));
          } finally {
            if (timeoutTimer !== null) clearTimeout(timeoutTimer);
            controllers.delete(controller);
          }
        };

        const readJson = async (response) => {
          try {
            return await response.json();
          } catch (error) {
            return null;
          }
        };

        const schedule = (delay) => {
          if (cancelled) return;
          if (pollTimer !== null) clearTimeout(pollTimer);
          pollTimer = setTimeout(() => {
            pollTimer = null;
            tick();
          }, delay);
        };

        const loadStatus = async () => {
          const response = await request(origin + controlUrl('/status'), STATUS_TIMEOUT_MS, {
            method: 'GET',
            mode: 'cors',
            cache: 'no-store',
            headers: { accept: 'application/json' },
          });
          if (!response.ok) throw httpError(tRef.current, response.status);
          const payload = await readJson(response);
          const normalized = normalizeStatusPayload(payload);
          if (normalized === null) {
            /* The relay reports its own startup/route failures as `ok: false` plus an
               `error` string; surface that instead of the generic shape complaint. */
            const relayError =
              isPlainObject(payload) && payload.ok === false ? stringValue(payload.error).trim() : '';
            throw new Error(relayError === '' ? tRef.current('error.badStatus') : relayError);
          }
          /* The wire body is what the next mount paints from, so it is kept beside the
             normalised answer: re-normalising it on the way back in is what keeps a stale
             cache from a different build out of this page. */
          return { snapshot: normalized, body: payload };
        };

        /* Consecutive failures. `setStatusError`/`setConnection` are driven off this rather
           than off one poll, so a Host that is merely busy does not empty the page. */
        let misses = 0;

        const tick = async () => {
          if (cancelled) return;
          try {
            const answer = await loadStatus();
            if (cancelled) return;
            misses = 0;
            setSnapshot(answer.snapshot);
            writeCachedStatus(answer.body);
            setStatusError('');
            setConnection('online');
            /* The widget write reloads the plugin, so its flag can trail the response by a
               poll or two; the optimistic value stands until the relay reports it, and
               `WIDGET_SETTLE_MS` stops it from outliving a write that never landed. */
            setWidgetPending((pending) =>
              pending !== null && answer.snapshot.usageWidget.enabled === pending ? null : pending,
            );
            /* The same reconciliation for the user-tracking switch: a poll that agrees with the
               click ends the optimistic value, so the checkbox is the relay's answer rather than
               a click waiting out its timer. */
            setUserTrackingPending((pending) =>
              pending !== null && answer.snapshot.userTracking.enabled === pending ? null : pending,
            );
          } catch (error) {
            if (cancelled) return;
            /* There is no second address to try: the API shares this page's origin, so a
               failure is the Host's — and when the Host answers with its own reason
               (`ok: false` plus `error`) that reason is what the banner shows.
               The last snapshot is kept, though: a plugin reload — a widget write, a route
               edit — fails this poll for a second or two, and blanking the page would throw
               away numbers that are still true. The next tick replaces it if it never
               comes back. */
            misses += 1;
            /* Below the threshold the page keeps the numbers it already has and says
               nothing: a reload, a route edit or a busy turn all fail a poll or two. */
            if (misses >= CONNECT_FAIL_THRESHOLD) {
              setStatusError(errorMessage(tRef.current, error));
              setConnection('offline');
            }
          } finally {
            /* In `finally` on purpose: a failure path that throws must still schedule the
               next tick, or one bad poll leaves a page that never recovers by itself. */
            schedule(POLL_INTERVAL_MS);
          }
        };

        schedule(0);

        return () => {
          cancelled = true;
          if (pollTimer !== null) clearTimeout(pollTimer);
          pollTimer = null;
          abortAll();
        };
        /* `refreshKey` is the one reason to restart the poll. `t` is read through `tRef`, so
           it is deliberately not a dependency: hardening, not a fix — today the page is handed
           a stable bound `t`, and this keeps a future per-render one from cancelling a poll. */
      }, [refreshKey]);

      /* Provider routes load once the relay is online and refresh after every mutation. */
      React.useEffect(() => {
        if (connection !== 'online') return undefined;
        let cancelled = false;
        const controller = new AbortController();
        setTargets((previous) => ({
          status: previous.data !== null ? 'refreshing' : 'loading',
          data: previous.data,
          error: '',
        }));
        (async () => {
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/targets', {
              method: 'GET',
              mode: 'cors',
              cache: 'no-store',
              headers: { accept: 'application/json' },
              signal: controller.signal,
            });
            if (!response.ok) throw httpError(t, response.status);
            let payload = null;
            try {
              payload = await response.json();
            } catch (error) {
              payload = null;
            }
            const normalized = normalizeTargets(payload);
            if (normalized === null) throw new Error(t('error.badTargets'));
            if (cancelled) return;
            setTargets({ status: 'ready', data: normalized, error: '' });
          } catch (error) {
            if (cancelled) return;
            if (error && error.name === 'AbortError') return;
            setTargets({ status: 'error', data: null, error: errorMessage(t, error) });
          }
        })();
        return () => {
          cancelled = true;
          try {
            controller.abort();
          } catch (error) {
            /* already settled */
          }
        };
      }, [connection, origin, targetsKey, t]);

      /*
       * The provider-list vocabulary, in a request of its own beside the routes.
       *
       * A Host from before this preference answers 404, and no control is offered: an
       * `available` flag carved out of a missing route is what keeps the page from drawing a
       * checkbox whose write would fail. The read repeats after a write (a config write
       * reloads the relay, so the truth is the re-read, never the response body alone).
       */
      React.useEffect(() => {
        if (connection !== 'online') return undefined;
        let cancelled = false;
        const controller = new AbortController();
        (async () => {
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/provider-facts', {
              method: 'GET',
              mode: 'cors',
              cache: 'no-store',
              headers: { accept: 'application/json' },
              signal: controller.signal,
            });
            if (!response.ok) {
              /* A 404 is the route being gone — an older Host, or a client bundle older than
                 the Host it is talking to — so the control is withdrawn and the cached answer
                 goes with it: a control whose write would 404 is worse than none. Any other
                 refusal (a 5xx, a rebind cutting the answer its own write caused) is a Host
                 that is merely busy, and the answer this tab already holds is still true, so
                 it stays until a read lands. */
              if (!cancelled && (response.status === 404 || providerFactsRef.current === null)) {
                setProviderFacts(null);
                setSortSupported(false);
                clearCachedFacts();
              }
              return;
            }
            let payload = null;
            try {
              payload = await response.json();
            } catch (error) {
              payload = null;
            }
            const next = normalizeProviderFactsPayload(payload);
            if (cancelled || next === null) return;
            const withSort =
              isPlainObject(payload) &&
              isPlainObject(payload.providerFacts) &&
              hasOwn(payload.providerFacts, 'sort');
            setProviderFacts(next);
            setSortSupported(withSort);
            /* Kept for the next mount, so a page reopened over a busy tab paints the display
               section before this read has had a chance to land. */
            writeCachedFacts(next, withSort);
            /* A write whose answer was cut by the reload it caused still landed, and this
               read is how the page finds out: a draft that now equals the server's answer is
               no longer a draft, so a checkbox stops looking unsaved. A draft that differs is
               an edit in progress and is left alone. */
            setFactsDraft((draft) => (draft !== null && sameProviderFacts(draft, next) ? null : draft));
          } catch (error) {
            /* No answer, no control: the composer row keeps the vocabulary it shipped with. */
          }
        })();
        return () => {
          cancelled = true;
          try {
            controller.abort();
          } catch (error) {
            /* already settled */
          }
        };
      }, [connection, origin, refreshKey]);

      /*
       * One Apply for the whole vocabulary.
       *
       * The write reloads the plugin, which cuts every response in flight on the relay — so
       * the staged edit is left in place until the Host answers, and the re-read after it is
       * what confirms the value. A cut connection is not a refusal: only an answer the relay
       * actually gave clears the draft and reports a failure.
       */
      const runProviderFacts = () => {
        if (factsDraft === null || factsBusy || providerFacts === null) return;
        if (sameProviderFacts(factsDraft, providerFacts)) return;
        /* One config write at a time: a second one rebinds the relay under the first one's
           still-open answer. Same gate the route and widget writes share. */
        if (busy !== null || busyRef.current !== null) return;
        busyRef.current = 'provider-facts';
        const next = factsDraft;
        const controller = new AbortController();
        actionControllerRef.current = controller;
        setFactsBusy(true);
        setFactsError('');
        setFactsNotice('');
        (async () => {
          let refused = false;
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/provider-facts', {
              method: 'POST',
              mode: 'cors',
              cache: 'no-store',
              headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                'x-oorp-client': CLIENT_HEADER,
              },
              body: JSON.stringify({ providerFacts: next }),
              signal: controller.signal,
            });
            let payload = null;
            try {
              payload = await response.json();
            } catch (error) {
              payload = null;
            }
            /* A 200 whose body refuses (`ok: false`) did not save anything either; every
               other action on this page reads that shape the same way. */
            if (!response.ok || (isPlainObject(payload) && payload.ok === false)) {
              refused = true;
              throw new Error(
                payloadErrorMessage(payload) || t('error.http', { status: String(response.status) }),
              );
            }
            const saved = normalizeProviderFactsPayload(payload);
            if (!mountedRef.current) return;
            if (saved !== null) {
              setProviderFacts(saved);
              writeCachedFacts(saved, sortSupported);
            }
            setFactsDraft(null);
            setFactsNotice(t('provider.facts.saved'));
            /* The relay rebinds, so ask again rather than trust a body that crossed it. */
            setRefreshKey((key) => key + 1);
          } catch (error) {
            if (!mountedRef.current) return;
            if (refused) {
              setFactsError(t('provider.facts.error', { message: errorMessage(t, error) }));
            } else if (factsRetryRef.current === null) {
              /* Unknown, not failed: the write may well have landed before the rebind cut
                 the answer, so the re-read is scheduled instead of the edit being called a
                 failure. */
              factsRetryRef.current = setTimeout(() => {
                factsRetryRef.current = null;
                if (mountedRef.current) setRefreshKey((key) => key + 1);
              }, FACTS_RETRY_MS);
            }
          } finally {
            if (mountedRef.current) setFactsBusy(false);
            if (busyRef.current === 'provider-facts') busyRef.current = null;
            if (actionControllerRef.current === controller) actionControllerRef.current = null;
          }
        })();
      };

      const runRouteAction = (kind, body, successKey, successName) => {
        if (busy !== null || busyRef.current !== null) return;
        const busyKey = body.name !== undefined ? String(body.name) : String(body.source);
        const controller = new AbortController();
        busyRef.current = busyKey;
        actionControllerRef.current = controller;
        setBusy({ kind: kind, key: busyKey });
        setActionError('');
        setNotice('');
        (async () => {
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/routes/' + kind, {
              method: 'POST',
              mode: 'cors',
              cache: 'no-store',
              headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                'x-oorp-client': CLIENT_HEADER,
              },
              body: JSON.stringify(body),
              signal: controller.signal,
            });
            let payload = null;
            try {
              payload = await response.json();
            } catch (error) {
              payload = null;
            }
            if (!response.ok) {
              throw new Error(payloadErrorMessage(payload) || t('error.http', { status: String(response.status) }));
            }
            if (isPlainObject(payload) && payload.ok === false) {
              throw new Error(payloadErrorMessage(payload) || t('error.http', { status: String(response.status) }));
            }
            if (!mountedRef.current) return;
            busyRef.current = null;
            setBusy(null);
            setNotice(t(successKey, { name: successName }));
            setTargetsKey((key) => key + 1);
            if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
            noticeTimerRef.current = setTimeout(() => {
              noticeTimerRef.current = null;
              if (mountedRef.current) setNotice('');
            }, NOTICE_MS);
          } catch (error) {
            if (!mountedRef.current) return;
            if (error && error.name === 'AbortError') return;
            busyRef.current = null;
            setBusy(null);
            setActionError(t('providers.actionFailed', { message: errorMessage(t, error) }));
          } finally {
            if (actionControllerRef.current === controller) {
              actionControllerRef.current = null;
              busyRef.current = null;
            }
          }
        })();
      };

      /* The tier every unchosen Session inherits. One profile-level preference, so it
         writes the plugin row (unlike a Session's choice, which is runtime state). */
      /*
       * Read back the profile defaults from the relay. Both are config writes, so the Loader
       * re-applies this plugin's row and the POST's own response can be cut mid-rebind.
       * The answer that matters is in `/targets`, read again with small gaps because the
       * listener may still be coming back up.
       */
      const readTargetsAfterWrite = async (controller) => {
        for (let attempt = 0; attempt < RECONCILE_DELAYS_MS.length; attempt += 1) {
          await sleepUntil(RECONCILE_DELAYS_MS[attempt], controller === undefined ? null : controller.signal);
          if (!mountedRef.current) return null;
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/targets', {
              method: 'GET',
              mode: 'cors',
              cache: 'no-store',
              headers: { accept: 'application/json' },
            });
            if (!response.ok) continue;
            let payload = null;
            try {
              payload = await response.json();
            } catch (error) {
              payload = null;
            }
            const normalized = normalizeTargets(payload);
            if (normalized !== null) return normalized;
          } catch (error) {
            /* Still rebinding: try the next gap. */
          }
        }
        return null;
      };

      const updateTargetProvider = (target, provider) => {
        if (busy !== null || busyRef.current !== null || provider === target.provider) return;
        const controller = new AbortController();
        busyRef.current = target.id;
        actionControllerRef.current = controller;
        setBusy({ kind: 'target-provider', key: target.id });
        setActionError('');
        void (async () => {
          let failure = '';
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/targets/register', {
              method: 'POST', mode: 'cors', cache: 'no-store',
              headers: { accept: 'application/json', 'content-type': 'application/json', 'x-oorp-client': CLIENT_HEADER },
              body: JSON.stringify({ id: target.id, upstream: target.upstream, provider: provider }),
              signal: controller.signal,
            });
            const payload = await readJsonSafe(response);
            if (!response.ok || (isPlainObject(payload) && payload.ok === false)) throw new Error(payloadErrorMessage(payload) || t('strip.stalled'));
          } catch (error) { failure = errorMessage(t, error); }
          const landed = await readTargetsAfterWrite(controller);
          if (!mountedRef.current) return;
          if (landed !== null) setTargets({ status: 'ready', data: landed, error: '' });
          if (landed === null || !landed.custom.some((entry) => entry.id === target.id && entry.provider === provider)) {
            setActionError(t('providers.actionFailed', { message: failure || t('strip.stalled') }));
          }
          setBusy(null);
          busyRef.current = null;
          if (actionControllerRef.current === controller) actionControllerRef.current = null;
        })();
      };

      /*
       * The profile-level default tier. Unlike the composer chip this one is a config
       * write, so it is the only tier action that can reload the plugin; the re-read
       * below decides between success and failure, exactly like the Models-page switch.
       */
      const runDefaultPreset = (preset) => {
        if (busy !== null || busyRef.current !== null) return;
        const controller = new AbortController();
        busyRef.current = 'tier-default';
        actionControllerRef.current = controller;
        setBusy({ kind: 'tier-default', key: 'tier-default' });
        setActionError('');
        setNotice('');
        (async () => {
          const wanted = preset;
          let failure = '';
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/tier/default', {
              method: 'POST',
              mode: 'cors',
              cache: 'no-store',
              headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                'x-oorp-client': CLIENT_HEADER,
              },
              body: JSON.stringify({ preset: preset }),
              signal: controller.signal,
            });
            let payload = null;
            try {
              payload = await response.json();
            } catch (error) {
              payload = null;
            }
            if (!response.ok) {
              throw new Error(payloadErrorMessage(payload) || t('error.http', { status: String(response.status) }));
            }
          } catch (error) {
            if (error && error.name === 'AbortError') return;
            failure = errorMessage(t, error);
          }

          const fresh = await readTargetsAfterWrite(controller);
          if (!mountedRef.current) return;
          if (fresh !== null) {
            const landed = fresh.tier === null ? null : fresh.tier.default;
            setTargets({ status: 'ready', data: fresh, error: '' });
            if (landed === wanted) failure = '';
          }
          busyRef.current = null;
          setBusy(null);
          if (actionControllerRef.current === controller) actionControllerRef.current = null;
          if (failure !== '') {
            setActionError(t('providers.actionFailed', { message: failure }));
            return;
          }
          setNotice(t('providers.noticeDefaultTier'));
          setTargetsKey((key) => key + 1);
          if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
          noticeTimerRef.current = setTimeout(() => {
            noticeTimerRef.current = null;
            if (mountedRef.current) setNotice('');
          }, NOTICE_MS);
        })();
      };

      /*
       * The precision floor every unchosen Session inherits — the sibling preference to the
       * preset above, and the same kind of write: one config key, one plugin reload, and the
       * re-read decides. A floor change carries that floor's own unknown-precision answer, so
       * moving from `full-width` to `eight-bit-up` does not keep the narrower one; the
       * checkbox beside the picker overrides it explicitly, and that is the one difference
       * from the chip, which has a single power switch.
       */
      const runDefaultPrecision = (choice) => {
        if (busy !== null || busyRef.current !== null) return;
        const wanted = normalizePrecisionChoice(choice);
        const controller = new AbortController();
        busyRef.current = 'precision-default';
        actionControllerRef.current = controller;
        setBusy({ kind: 'precision-default', key: 'precision-default' });
        setActionError('');
        setNotice('');
        (async () => {
          let failure = '';
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/precision/default', {
              method: 'POST',
              mode: 'cors',
              cache: 'no-store',
              headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                'x-oorp-client': CLIENT_HEADER,
              },
              body: JSON.stringify({
                precision: { floor: wanted.floor, includeUnknown: wanted.includeUnknown },
              }),
              signal: controller.signal,
            });
            let payload = null;
            try {
              payload = await response.json();
            } catch (error) {
              payload = null;
            }
            if (!response.ok) {
              throw new Error(payloadErrorMessage(payload) || t('error.http', { status: String(response.status) }));
            }
          } catch (error) {
            if (error && error.name === 'AbortError') return;
            failure = errorMessage(t, error);
          }

          const fresh = await readTargetsAfterWrite(controller);
          if (!mountedRef.current) return;
          if (fresh !== null) {
            const landed = fresh.precision === null ? null : fresh.precision.default;
            setTargets({ status: 'ready', data: fresh, error: '' });
            if (
              landed !== null &&
              landed.floor === wanted.floor &&
              landed.includeUnknown === wanted.includeUnknown
            ) {
              failure = '';
            }
          }
          busyRef.current = null;
          setBusy(null);
          if (actionControllerRef.current === controller) actionControllerRef.current = null;
          if (failure !== '') {
            setActionError(t('providers.actionFailed', { message: failure }));
            return;
          }
          setNotice(t('providers.noticeDefaultPrecision'));
          setTargetsKey((key) => key + 1);
          if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
          noticeTimerRef.current = setTimeout(() => {
            noticeTimerRef.current = null;
            if (mountedRef.current) setNotice('');
          }, NOTICE_MS);
        })();
      };

      /*
       * The sidebar card's own switch. It is a config write, so the relay reloads the plugin
       * to apply it and `/status` can fail — or still answer the old flag — for a second
       * afterwards. The click is held optimistically and the read-back decides; the page
       * keeps its snapshot through the reload, so nothing blanks while that settles.
       */
      const runWidgetToggle = (enabled) => {
        if (busy !== null || busyRef.current !== null) return;
        const controller = new AbortController();
        busyRef.current = 'widget';
        actionControllerRef.current = controller;
        setBusy({ kind: 'widget', key: 'widget' });
        setWidgetError('');
        setWidgetPending(enabled);
        /* The optimistic value is bounded: if the read-back never agrees — a write that
           never landed, a relay that stayed down — the next status answer wins over the
           click rather than the checkbox claiming a preference that was never saved. */
        if (widgetTimerRef.current !== null) {
          clearTimeout(widgetTimerRef.current);
          widgetTimerRef.current = null;
        }
        widgetTimerRef.current = setTimeout(() => {
          widgetTimerRef.current = null;
          if (mountedRef.current) setWidgetPending(null);
        }, WIDGET_SETTLE_MS);
        (async () => {
          /* Set only for an answer the relay actually gave: a cut connection is not a
             refusal, and a reload can cut it after the write landed. */
          let refused = false;
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/widget', {
              method: 'POST',
              mode: 'cors',
              cache: 'no-store',
              headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                'x-oorp-client': CLIENT_HEADER,
              },
              body: JSON.stringify({ enabled: enabled }),
              signal: controller.signal,
            });
            let payload = null;
            try {
              payload = await response.json();
            } catch (error) {
              payload = null;
            }
            if (!response.ok) {
              refused = true;
              throw new Error(payloadErrorMessage(payload) || t('error.http', { status: String(response.status) }));
            }
            if (!mountedRef.current) return;
            /* The write landed; the reload is the only thing left, so re-read now rather
               than after the interval. The click stands until the relay reports it. */
            setRefreshKey((key) => key + 1);
          } catch (error) {
            if (!mountedRef.current) return;
            if (refused) {
              setWidgetPending(null);
              setWidgetError(t('usage.toggleFailed', { message: errorMessage(t, error) }));
            }
            /* Otherwise the outcome is unknown: the config write may well have landed
               before the connection dropped, so the checkbox keeps the click and the next
               status answer is the truth. Saying "failed" here would be a guess. */
          } finally {
            if (mountedRef.current) {
              busyRef.current = null;
              setBusy(null);
            }
            if (actionControllerRef.current === controller) actionControllerRef.current = null;
          }
        })();
      };

      /*
       * The user-tracking switch. The same shape as the card's switch above — a config
       * write that reloads the plugin, so the click is held optimistically and the read-back
       * decides — because it is the same kind of preference: one boolean, one key, one
       * reload. Turning it on for the first time also mints the identifier, which is why the
       * hint under the checkbox prints the value the next poll reports.
       */
      const runUserTrackingToggle = (enabled) => {
        if (busy !== null || busyRef.current !== null) return;
        const controller = new AbortController();
        busyRef.current = 'userTracking';
        actionControllerRef.current = controller;
        setBusy({ kind: 'userTracking', key: 'userTracking' });
        setUserTrackingError('');
        setUserTrackingPending(enabled);
        /* Bounded like the card's click: if the read-back never agrees — a write that never
           landed, a relay that stayed down — the next status answer wins over the click. */
        if (userTrackingTimerRef.current !== null) {
          clearTimeout(userTrackingTimerRef.current);
          userTrackingTimerRef.current = null;
        }
        userTrackingTimerRef.current = setTimeout(() => {
          userTrackingTimerRef.current = null;
          if (mountedRef.current) setUserTrackingPending(null);
        }, WIDGET_SETTLE_MS);
        (async () => {
          let refused = false;
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/user-tracking', {
              method: 'POST',
              mode: 'cors',
              cache: 'no-store',
              headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                'x-oorp-client': CLIENT_HEADER,
              },
              body: JSON.stringify({ enabled: enabled }),
              signal: controller.signal,
            });
            let payload = null;
            try {
              payload = await response.json();
            } catch (error) {
              payload = null;
            }
            if (!response.ok) {
              refused = true;
              throw new Error(payloadErrorMessage(payload) || t('error.http', { status: String(response.status) }));
            }
            if (!mountedRef.current) return;
            /* The write landed; re-read now rather than on the next interval, so the hint
               can name the identifier that was just generated. */
            setRefreshKey((key) => key + 1);
          } catch (error) {
            if (!mountedRef.current) return;
            if (refused) {
              setUserTrackingPending(null);
              setUserTrackingError(t('userTracking.toggleFailed', { message: errorMessage(t, error) }));
            }
            /* Otherwise the outcome is unknown: the write may have landed before the reload
               cut the answer, so the click stands and the next poll is the truth. */
          } finally {
            if (mountedRef.current) {
              busyRef.current = null;
              setBusy(null);
            }
            if (actionControllerRef.current === controller) actionControllerRef.current = null;
          }
        })();
      };

      /*
       * Ask the relay to fill effort levels onto every route this page owns.
       * It is a config write, so it shares the create/remove guards: one action
       * at a time, aborted on unmount, and the same error line. A refresh (not
       * the response) drives the rows, and `changed: false` is calm — nothing
       * was written because every owned route already had a capability.
       */
      const runRepair = () => {
        if (busy !== null || busyRef.current !== null) return;
        const controller = new AbortController();
        busyRef.current = 'repair';
        actionControllerRef.current = controller;
        setBusy({ kind: 'repair', key: 'repair' });
        setActionError('');
        setNotice('');
        (async () => {
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/routes/repair', {
              method: 'POST',
              mode: 'cors',
              cache: 'no-store',
              headers: {
                accept: 'application/json',
                'content-type': 'application/json',
                'x-oorp-client': CLIENT_HEADER,
              },
              body: '{}',
              signal: controller.signal,
            });
            let payload = null;
            try {
              payload = await response.json();
            } catch (error) {
              payload = null;
            }
            if (!response.ok) {
              throw new Error(payloadErrorMessage(payload) || t('error.http', { status: String(response.status) }));
            }
            if (isPlainObject(payload) && payload.ok === false) {
              throw new Error(payloadErrorMessage(payload) || t('error.http', { status: String(response.status) }));
            }
            const result = normalizeRepairPayload(payload);
            if (result === null) throw new Error(t('error.badRepair'));
            if (!mountedRef.current) return;
            busyRef.current = null;
            setBusy(null);
            let message;
            if (result.changed) {
              message = t('providers.noticeRepaired', { count: formatCount(result.models) });
              if (result.unresolved > 0) {
                message += ' ' + t('providers.noticeRepairedUnresolved', { count: formatCount(result.unresolved) });
              }
            } else if (result.unresolved > 0) {
              message = t('providers.noticeRepairUnresolved', { count: formatCount(result.unresolved) });
            } else {
              message = t('providers.noticeRepairNoop');
            }
            setNotice(message);
            setTargetsKey((key) => key + 1);
            if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
            noticeTimerRef.current = setTimeout(() => {
              noticeTimerRef.current = null;
              if (mountedRef.current) setNotice('');
            }, NOTICE_MS);
          } catch (error) {
            if (!mountedRef.current) return;
            if (error && error.name === 'AbortError') return;
            busyRef.current = null;
            setBusy(null);
            setActionError(t('providers.actionFailed', { message: errorMessage(t, error) }));
          } finally {
            if (actionControllerRef.current === controller) {
              actionControllerRef.current = null;
              busyRef.current = null;
            }
          }
        })();
      };

      const copyBaseURL = (path, url) => {
        writeClipboard(url)
          .then((ok) => {
            if (!mountedRef.current) return;
            if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
            setCopyState({ path: path, ok: ok });
            copyTimerRef.current = setTimeout(() => {
              copyTimerRef.current = null;
              if (mountedRef.current) setCopyState(null);
            }, COPY_FEEDBACK_MS);
          })
          .catch(() => {});
      };

      const retryConnection = () => {
        setConnection('checking');
        setStatusError('');
        setRefreshKey((key) => key + 1);
      };

      const reloadTargets = () => setTargetsKey((key) => key + 1);

      /* ---------------------------------------------------------------- derived values */

      /* The relay's own address is the Host's business: it is where pi-ai sends
         requests, not where this page sends them. Unknown only if the payload
         predates the field. */
      const relayOrigin =
        snapshot !== null && snapshot.origin !== '' ? snapshot.origin : t('common.unknown');
      const upstreamHost = snapshot !== null ? hostOf(snapshot.upstream) : '';
      const mounts = snapshot !== null ? snapshot.mounts : [];
      const metrics = snapshot !== null ? snapshot.metrics : null;
      const totalTokens = metrics !== null ? metrics.promptTokens + metrics.completionTokens : 0;
      const byTier = metrics !== null ? metrics.byTier : {};

      const targetsData = targets.data;
      const createdNames = Object.create(null);
      if (targetsData !== null) {
        for (const route of targetsData.created) createdNames[route.name] = true;
      }
      let missingReasoningTotal = 0;
      if (targetsData !== null) {
        for (const route of targetsData.created) missingReasoningTotal += route.missingReasoning;
      }
      const reasoningFill = targetsData !== null && targetsData.reasoning !== null ? targetsData.reasoning.fill : null;

      const connectionKey =
        connection === 'online' ? 'status.online' : connection === 'offline' ? 'status.offline' : 'status.checking';

      let savingsSentence = t('savings.idle');
      if (metrics !== null) {
        if (metrics.requests === 0) {
          savingsSentence = t('savings.idle');
        } else if (totalTokens === 0 || metrics.effectiveMultiplier === null) {
          savingsSentence = t('savings.noTokens');
        } else {
          const rounded = roundTwo(metrics.effectiveMultiplier);
          const label = t('common.multiplier', { value: String(rounded) });
          if (rounded < 0.995) savingsSentence = t('savings.below', { multiplier: label });
          else if (rounded > 1.005) savingsSentence = t('savings.above', { multiplier: label });
          else savingsSentence = t('savings.equal', { multiplier: label });
        }
      }

      /*
       * Money beside the counters. `costUsd` is what OpenRouter charged across the retained
       * window and `todayUsd` the local day in progress; both are read from each response's
       * own `usage.cost`, so nothing here is derived from a price table. A Host that predates
       * the fields reports null, and the block then shows only what it always did.
       */
      const hasCost = metrics !== null && metrics.costUsd !== null;
      const tierCosts = [];
      if (hasCost) {
        for (const tierKey of Object.keys(metrics.byTier)) {
          const bucket = metrics.byTier[tierKey];
          if (bucket.requests === 0) continue;
          tierCosts.push({ tier: tierKey, requests: bucket.requests, costUsd: bucket.costUsd });
        }
        /* Cost first, so the expensive preset is not lost at the bottom of a long list. */
        tierCosts.sort((left, right) => {
          const leftCost = left.costUsd === null ? 0 : left.costUsd;
          const rightCost = right.costUsd === null ? 0 : right.costUsd;
          if (rightCost !== leftCost) return rightCost - leftCost;
          return left.tier < right.tier ? -1 : left.tier > right.tier ? 1 : 0;
        });
      }

      /* ---------------------------------------------------------------- render helpers */

      const header = h(
        'header',
        { style: HEADER_STYLE },
        h(
          'div',
          { style: HEADER_ROW_STYLE },
          h('span', { style: dotStyle(connection), 'aria-hidden': 'true' }),
          chrome.title ? h('h2', { style: TITLE_STYLE }, t('card.title')) : null,
          h('span', { role: 'status', 'aria-live': 'polite', style: STATUS_TEXT_STYLE }, t(connectionKey)),
          snapshot !== null && snapshot.version !== ''
            ? h(
                'span',
                { style: Object.assign({}, STATUS_TEXT_STYLE, { color: COLORS.tertiary }) },
                t('common.version', { version: snapshot.version }),
              )
            : null,
        ),
        h(
          'div',
          { style: META_ROW_STYLE },
          h(
            'span',
            { style: META_ITEM_STYLE },
            h('span', { style: META_LABEL_STYLE }, t('header.relay')),
            h('code', { style: codeStyle }, relayOrigin),
          ),
          h(
            'span',
            { style: META_ITEM_STYLE },
            h('span', { style: META_LABEL_STYLE }, t('header.upstream')),
            h('code', { style: codeStyle }, upstreamHost !== '' ? upstreamHost : t('common.unknown')),
          ),
        ),
      );

      const renderOffline = () =>
        h(
          'section',
          { style: sectionStyle() },
          h('h4', { style: H4_STYLE }, t('offline.title')),
          statusError !== ''
            ? h('p', { style: HINT_STYLE }, t('offline.reason', { message: statusError }))
            : null,
          h('p', { style: HINT_STYLE }, t('offline.hint')),
          h('div', null, h(ActionButton, { label: t('offline.retry'), onClick: retryConnection })),
        );

      const renderMounts = () => {
        const pinned = pinnedMounts(mounts);
        const rows =
          pinned.length === 0
            ? [
                h(
                  'tr',
                  { key: 'empty' },
                  h(
                    'td',
                    { colSpan: 5, style: Object.assign({}, TD_STYLE, { color: COLORS.secondary }) },
                    t('mounts.empty'),
                  ),
                ),
              ]
            : pinned.map((entry) => {
                const mount = entry.mount;
                const baseURL = joinURL(relayOrigin, mount.path);
                const copying = copyState !== null && copyState.path === mount.path;
                const copied = copying && copyState.ok === true;
                return h(
                  'tr',
                  { key: mount.path },
                  h(
                    'td',
                    { style: TD_STYLE },
                    h('div', { style: codeStyle }, mount.path),
                    h('div', { style: mutedCodeStyle }, baseURL),
                  ),
                  h(
                    'td',
                    { style: TD_STYLE },
                    h('span', { style: BADGE_STYLE }, t('preset.' + entry.preset)),
                  ),
                  h('td', { style: TD_RIGHT_STYLE }, formatCount(mount.requests)),
                  h(
                    'td',
                    { style: TD_RIGHT_STYLE },
                    formatCount(mount.promptTokens + mount.completionTokens),
                  ),
                  h(
                    'td',
                    { style: TD_RIGHT_STYLE },
                    h(ActionButton, {
                      label: copying
                        ? copied
                          ? t('mounts.copied')
                          : t('mounts.copyFailed')
                        : t('mounts.copy'),
                      ariaLabel: t('mounts.copyAria', { path: mount.path }),
                      title: baseURL,
                      onClick: () => copyBaseURL(mount.path, baseURL),
                    }),
                  ),
                );
              });

        return h(
          'section',
          { style: sectionStyle() },
          h(
            'table',
            { style: TABLE_STYLE },
            h(
              'caption',
              { style: CAPTION_STYLE },
              t('mounts.caption'),
              h('span', { style: CAPTION_HINT_STYLE }, t('mounts.hint')),
            ),
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', { scope: 'col', style: TH_STYLE }, t('mounts.column.mount')),
                h('th', { scope: 'col', style: TH_STYLE }, t('mounts.column.preset')),
                h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('mounts.column.requests')),
                h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('mounts.column.tokens')),
                h(
                  'th',
                  { scope: 'col', style: TH_RIGHT_STYLE },
                  h('span', { style: visuallyHidden }, t('mounts.column.copy')),
                ),
              ),
            ),
            h('tbody', null, rows),
          ),
          h(
            'span',
            { role: 'status', style: visuallyHidden },
            copyState === null ? '' : copyState.ok === true ? t('mounts.copied') : t('mounts.copyFailed'),
          ),
        );
      };

      /*
       * The card's own switch, beside the numbers it produces. The Host answers it on the
       * same control API; a Host from before the preference reports `available: false` and
       * no checkbox is offered for an endpoint that would not answer.
       */
      const renderWidgetToggle = () => {
        if (snapshot === null || snapshot.usageWidget.available !== true) return null;
        const enabled = widgetPending === null ? snapshot.usageWidget.enabled : widgetPending;
        return h(
          'div',
          { style: USAGE_TOGGLE_ROW_STYLE },
          h(
            'label',
            { style: USAGE_TOGGLE_STYLE },
            h('input', {
              type: 'checkbox',
              checked: enabled,
              disabled: busy !== null,
              onChange: (event) => runWidgetToggle(event.target.checked),
            }),
            h('span', null, t('usage.toggleSettings')),
          ),
          h('p', { style: HINT_STYLE }, t('usage.toggleHint')),
          widgetError !== '' ? h('p', { role: 'alert', style: ALERT_STYLE }, widgetError) : null,
        );
      };

      const renderSavings = () => {
        /* Today's bill is the number this page is opened for; requests, tokens and the
           multiplier are the reconciliation beside it. A Host that predates the money fields
           keeps the old counters, so no headline is invented from a missing amount. */
        const summaryRow = (label, value, title, last) =>
          h(
            'div',
            { style: last ? SPEND_HERO_ROW_LAST_STYLE : SPEND_HERO_ROW_STYLE },
            h('span', null, label),
            h('span', { title: title, style: SPEND_HERO_ROW_VALUE_STYLE }, value),
          );
        const spendSummary = hasCost
          ? h(
              'div',
              { style: SPEND_HERO_STYLE },
              h(
                'div',
                { style: SPEND_HERO_MAIN_STYLE },
                h('span', { style: SPEND_HERO_LABEL_STYLE }, t('usage.today')),
                h(
                  'strong',
                  { title: usdText(t, metrics.todayUsd), style: SPEND_HERO_VALUE_STYLE },
                  usdHeadline(t, metrics.todayUsd),
                ),
              ),
              h(
                'div',
                { style: SPEND_HERO_SIDE_STYLE },
                summaryRow(t('usage.total'), usdHeadline(t, metrics.costUsd), usdText(t, metrics.costUsd), false),
                summaryRow(t('savings.multiplier'), multiplierLabel(t, metrics.effectiveMultiplier), undefined, false),
                summaryRow(t('savings.requests'), formatCount(metrics.requests), undefined, false),
                summaryRow(t('savings.tokens'), formatCount(totalTokens), undefined, true),
              ),
            )
          : h(
              'div',
              { style: STATS_ROW_STYLE },
              h(
                'div',
                { style: STAT_STYLE },
                h('span', { style: STAT_LABEL_STYLE }, t('savings.requests')),
                h('span', { style: { font: FONTS.strong } }, formatCount(metrics !== null ? metrics.requests : 0)),
              ),
              h(
                'div',
                { style: STAT_STYLE },
                h('span', { style: STAT_LABEL_STYLE }, t('savings.tokens')),
                h('span', { style: { font: FONTS.strong } }, formatCount(totalTokens)),
              ),
              h(
                'div',
                { style: STAT_STYLE },
                h('span', { style: STAT_LABEL_STYLE }, t('savings.multiplier')),
                h('span', { style: { font: FONTS.metric } }, multiplierLabel(t, metrics !== null ? metrics.effectiveMultiplier : null)),
              ),
            );
        const maxTierCost = tierCosts.reduce(
          (max, row) => (row.costUsd !== null && row.costUsd > max ? row.costUsd : max),
          0,
        );
        return h(
          'section',
          { style: sectionStyle() },
          h('h4', { style: H4_STYLE }, t('savings.caption')),
          spendSummary,
          tierCosts.length === 0
            ? null
            : h(
                'div',
                { style: COST_BLOCK_STYLE },
                h('span', { style: SUB_LABEL_STYLE }, t('usage.byTier')),
                tierCosts.map((row) => {
                  const width = costBarWidth(row.costUsd, maxTierCost);
                  return h(
                    'div',
                    { key: row.tier, style: COST_BAR_ROW_STYLE },
                    h(
                      'span',
                      { style: COST_BAR_LABEL_STYLE },
                      h('span', { style: COST_BAR_NAME_STYLE }, usageTierLabel(t, row.tier)),
                      h(
                        'span',
                        { style: COST_BAR_META_STYLE },
                        t('usage.requests', { count: formatCount(row.requests) }),
                      ),
                    ),
                    h(
                      'span',
                      { style: COST_BAR_TRACK_STYLE, 'aria-hidden': 'true' },
                      h('span', { style: Object.assign({}, COST_BAR_FILL_STYLE, { width: width + '%' }) }),
                    ),
                    h(
                      'span',
                      { title: usdText(t, row.costUsd), style: COST_BAR_VALUE_STYLE },
                      usdHeadline(t, row.costUsd),
                    ),
                  );
                }),
              ),
          h('p', { style: PARAGRAPH_STYLE }, savingsSentence),
          h('p', { style: HINT_STYLE }, t('savings.note')),
          renderWidgetToggle(),
        );
      };

      const renderRecent = () => {
        const rows =
          metrics === null || metrics.recent.length === 0
            ? [
                h(
                  'tr',
                  { key: 'empty' },
                  h(
                    'td',
                    { colSpan: 5, style: Object.assign({}, TD_STYLE, { color: COLORS.secondary }) },
                    t('recent.empty'),
                  ),
                ),
              ]
            : metrics.recent.map((entry, index) => {
                const time = localTime(entry.at);
                const tokensTitle =
                  entry.tokens === null && entry.bytes !== null
                    ? t('recent.bytesTitle', { bytes: formatCount(entry.bytes) })
                    : undefined;
                // A preset is the outcome a person picked; a path mount only has a raw
                // tier, so fall back to it before calling the request unpinned.
                const presetLabel = entry.preset === null ? '' : t('preset.' + entry.preset);
                return h(
                  'tr',
                  { key: String(index) },
                  h(
                    'td',
                    { style: TD_STYLE },
                    h(
                      'span',
                      { style: BADGE_STYLE },
                      presetLabel !== '' ? presetLabel : entry.tier === null ? t('preset.none') : entry.tier,
                    ),
                  ),
                  h(
                    'td',
                    { style: TD_STYLE },
                    h('div', { style: codeStyle }, entry.model !== '' ? entry.model : t('common.notAvailable')),
                    time !== '' ? h('div', { style: { color: COLORS.secondary, font: FONTS.tiny } }, time) : null,
                    entry.streaming
                      ? h(
                          'span',
                          { style: { color: COLORS.secondary, font: FONTS.tiny }, title: t('recent.streamTitle') },
                          t('recent.stream'),
                        )
                      : null,
                  ),
                  h(
                    'td',
                    { style: TD_STYLE },
                    entry.status === null ? t('common.notAvailable') : String(entry.status),
                  ),
                  h(
                    'td',
                    { style: TD_RIGHT_STYLE },
                    entry.ms === null ? t('common.notAvailable') : t('common.ms', { value: formatCount(entry.ms) }),
                  ),
                  h(
                    'td',
                    { style: TD_RIGHT_STYLE, title: tokensTitle },
                    entry.tokens === null ? t('common.notAvailable') : formatCount(entry.tokens),
                  ),
                );
              });

        return h(
          'section',
          { style: sectionStyle() },
          h(
            'table',
            { style: TABLE_STYLE },
            h(
              'caption',
              { style: CAPTION_STYLE },
              t('recent.caption'),
              h('span', { style: CAPTION_HINT_STYLE }, t('recent.hint')),
            ),
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', { scope: 'col', style: TH_STYLE }, t('recent.column.tier')),
                h('th', { scope: 'col', style: TH_STYLE }, t('recent.column.model')),
                h('th', { scope: 'col', style: TH_STYLE }, t('recent.column.status')),
                h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('recent.column.ms')),
                h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('recent.column.tokens')),
              ),
            ),
            h('tbody', null, rows),
          ),
        );
      };

      /* Both tabs that read /targets draw the same loading, error and unavailable shape;
         only the panel decides which half of the answer it shows. */
      const renderTargetsState = () => {
        if (targets.status === 'error') {
          return h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: '8px',
                minWidth: 0,
              },
            },
            h(
              'p',
              { role: 'alert', style: ALERT_STYLE },
              targets.error !== '' ? targets.error : t('error.badTargets'),
            ),
            h('div', null, h(ActionButton, { label: t('providers.retry'), onClick: reloadTargets })),
          );
        }
        if (targetsData === null) {
          return h('p', { style: HINT_STYLE }, t('providers.loading'));
        }
        if (targetsData.available !== true) {
          return h(
            'p',
            { style: HINT_STYLE },
            targetsData.reason !== ''
              ? t('providers.unavailable', { reason: targetsData.reason })
              : t('providers.unavailableNoReason'),
          );
        }
        return null;
      };

      /* Profile defaults for a Session that has not chosen yet. Which preset one *particular*
         Session runs on is the composer chip, so the two never compete for the same click. */
      const renderRoutingDefaults = () => {
        const state = renderTargetsState();
        let body = state;
        if (state === null) {
          const presetTable = normalizePresetTable(targetsData.tier);
          const presetChoice =
            presetTable !== null && presetTable.presets.length > 0
              ? h(
                  'div',
                  { style: ROW_STYLE },
                  h(
                    'div',
                    { style: ROW_INFO_STYLE },
                    h('span', { style: SUB_LABEL_STYLE }, t('providers.defaultTierCaption')),
                    h('span', { style: HINT_STYLE }, t('providers.defaultTierHint')),
                  ),
                  h(
                    'div',
                    { style: ROW_CONTROL_STYLE },
                    h(TierSelect, {
                      value: presetTable.default,
                      options: presetTable.presets.map((preset) => ({
                        value: preset,
                        label: t('preset.' + preset),
                      })),
                      ariaLabel: t('providers.defaultTierAria'),
                      disabled: busy !== null,
                      onChange: runDefaultPreset,
                    }),
                  ),
                )
              : null;
          /* The floor an unchosen Session inherits, beside the preset for the same reason:
             both are profile preferences, while the composer chip chooses for one Session. The
             rows live in one builder (see precisionDefaultControls) so the suite can execute
             them for a floor other than any, and a Host that predates the field answers no
             table — the rows are then absent rather than offering a 404ing write. */
          const precisionControls = precisionDefaultControls(t, {
            table: targetsData.precision,
            busy: busy !== null,
            onChange: runDefaultPrecision,
          });
          /* What each preset actually sends, written once where it can be read calmly. The
             composer menu deliberately carries labels only: a picker that explains itself in
             nine paragraphs is not a picker. */
          const presetGlossary =
            presetTable !== null && presetTable.presets.length > 0
              ? h(
                  'div',
                  { style: PRESET_GRID_STYLE },
                  h(
                    'span',
                    { style: Object.assign({}, SUB_LABEL_STYLE, { gridColumn: '1 / -1' }) },
                    t('providers.presetCaption'),
                  ),
                  presetTable.presets.map((preset) =>
                    h(
                      'div',
                      { key: preset, style: PRESET_ENTRY_STYLE },
                      h('span', { style: SUB_LABEL_STYLE }, t('preset.' + preset)),
                      h('span', { style: HINT_STYLE }, t('preset.' + preset + '.desc')),
                    ),
                  ),
                )
              : null;
          body = h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
            presetChoice,
            precisionControls === null ? null : precisionControls.choice,
            precisionControls === null ? null : precisionControls.unknown,
            presetGlossary,
          );
        }
        return h(
          'section',
          { style: sectionStyle() },
          h('h4', { style: H4_STYLE }, t('routing.caption')),
          h('p', { style: HINT_STYLE }, t('routing.hint')),
          body,
        );
      };

      /* The routes themselves and the repair an operator can apply to the models a route
         declares. Pinned base URLs sit above this on the same tab. */
      const renderRoutes = () => {
        const state = renderTargetsState();
        let body = state;
        if (state === null) {
          const rows = [];
          const repairing = busy !== null && busy.kind === 'repair';
          if (targetsData.created.length === 0) {
            rows.push(h('p', { key: 'empty', style: HINT_STYLE }, t('providers.createdEmpty')));
          } else {
            for (const route of targetsData.created) {
              const removing = busy !== null && busy.kind === 'remove' && busy.key === route.name;
              rows.push(
                h(
                  'div',
                  { key: route.name, style: ROW_STYLE },
                  h(
                    'div',
                    { style: ROW_INFO_STYLE },
                     h('code', { style: codeStyle }, route.name),
                     h('span', { style: BADGE_STYLE }, t('provider.kind.' + route.provider)),
                    h(
                      'span',
                      { style: HINT_STYLE },
                      t(route.provider === PROVIDER_ROUTERPLUS ? 'provider.routeMetaRouterplus' : 'providers.routeMeta', {
                        source: route.source !== '' ? route.source : t('common.unknown'),
                        tier: route.tier === null ? t('common.defaultTier') : route.tier,
                        count: formatCount(route.modelCount),
                      }),
                    ),
                    route.baseURL !== ''
                      ? h('span', { style: mutedCodeStyle }, t('providers.routeBase', { url: route.baseURL }))
                      : null,
                    route.missingReasoning > 0
                      ? h(
                          'span',
                          { style: WARN_HINT_STYLE },
                          t('providers.missingReasoning', { count: formatCount(route.missingReasoning) }),
                        )
                      : null,
                  ),
                  h(
                    'div',
                    { style: ROW_CONTROL_STYLE },
                    h(ActionButton, {
                      label: removing ? t('providers.removing') : t('providers.remove'),
                      ariaLabel: t('providers.removeAria', { name: route.name }),
                      disabled: busy !== null,
                      onClick: () =>
                        runRouteAction('remove', { name: route.name }, 'providers.noticeRemoved', route.name),
                    }),
                  ),
                ),
              );
            }
          }
          /* One line of context next to the repair action, only when it helps: how a fill
             would source the capability. No settings form lives here. */
          let reasoningHint = '';
          if (reasoningFill === 'never') reasoningHint = t('providers.reasoningNever');
          else if (reasoningFill === 'default') reasoningHint = t('providers.reasoningDefault');
          else if (reasoningFill === 'evidence') reasoningHint = t('providers.reasoningEvidence');
          const repair =
            missingReasoningTotal > 0
              ? h(
                  'div',
                  { style: REPAIR_ROW_STYLE },
                  h(ActionButton, {
                    label: repairing
                      ? t('providers.repairing')
                      : t('providers.repair', { count: formatCount(missingReasoningTotal) }),
                    ariaLabel: t('providers.repairAria', { count: formatCount(missingReasoningTotal) }),
                    disabled: busy !== null,
                    onClick: runRepair,
                  }),
                  reasoningHint !== '' ? h('p', { style: HINT_STYLE }, reasoningHint) : null,
                )
              : null;
           body = h(
             'div',
             { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
             h('div', { style: SUB_LABEL_STYLE }, t('provider.customCaption')),
             targetsData.custom.map((target) => h('div', { key: target.id, style: ROW_STYLE },
               h('div', { style: ROW_INFO_STYLE }, h('code', { style: codeStyle }, target.id),
                 h('span', { style: mutedCodeStyle }, target.upstream),
                 h('span', { style: BADGE_STYLE }, t('provider.kind.' + target.provider))),
               h('label', { style: ROW_CONTROL_STYLE }, t('provider.kind'), ' ', h('select', {
                 value: target.provider, disabled: busy !== null,
                 onChange: (event) => updateTargetProvider(target, event.target.value),
               }, h('option', { value: PROVIDER_OPENROUTER }, t('provider.kind.openrouter')),
                  h('option', { value: PROVIDER_ROUTERPLUS }, t('provider.kind.routerplus')))))),
             h('div', { style: SUB_LABEL_STYLE }, t('providers.createdCaption')),
            rows,
            repair,
          );
        }
        return h(
          'section',
          { style: sectionStyle() },
          h('h4', { style: H4_STYLE }, t('providers.caption')),
          h('p', { style: HINT_STYLE }, t('providers.explain')),
          body,
        );
      };

      /*
       * What an endpoint row states in the composer menu.
       *
       * Its own section rather than a line inside "Provider routes": this is not a routing
       * decision, it is how one row reads. Nothing is drawn when the Host has no such route,
       * because a preference that cannot be saved must not be offered.
       */
      const renderProviderFacts = () => {
        /* A dedicated tab cannot be empty: a Host that predates the route still gets the
           heading and the reason, rather than a blank panel where a control should be. */
        if (providerFacts === null) {
          return h(
            'section',
            { style: sectionStyle() },
            h('h4', { style: H4_STYLE }, t('provider.facts.caption')),
            h('p', { style: HINT_STYLE }, t('provider.facts.unavailable')),
          );
        }
        const shown = factsDraft === null ? providerFacts : factsDraft;
        /* Staging a value and then putting it back is not a change: comparing the two states
           rather than "is a draft present" keeps Apply from offering a write that would only
           reload the relay to store what is already there. */
        const dirty = factsDraft !== null && !sameProviderFacts(factsDraft, providerFacts);
        const stage = (change) => {
          setFactsDraft(Object.assign({}, shown, change));
          setFactsNotice('');
          setFactsError('');
        };
        return h(
          'section',
          { style: sectionStyle() },
          h('h4', { style: H4_STYLE }, t('provider.facts.caption')),
          h('p', { style: HINT_STYLE }, t('provider.facts.hint')),
          h(
            'div',
            { style: FACTS_ROW_STYLE },
            PROVIDER_FACT_KEYS.map((key) =>
              h(
                'label',
                { key: key, style: USAGE_TOGGLE_STYLE },
                h('input', {
                  type: 'checkbox',
                  checked: shown[key] === true,
                  disabled: factsBusy,
                  onChange: (event) => stage({ [key]: event.target.checked }),
                }),
                h('span', null, t('provider.facts.' + key)),
              ),
            ),
          ),
          h(
            'div',
            { style: ROW_STYLE },
            h(
              'div',
              { style: ROW_INFO_STYLE },
              h('span', { style: SUB_LABEL_STYLE }, t('provider.facts.percentiles')),
              h('span', { style: HINT_STYLE }, t('provider.facts.percentiles.hint')),
            ),
            h(
              'div',
              { style: ROW_CONTROL_STYLE },
              h(TierSelect, {
                value: shown.percentiles,
                disabled: factsBusy,
                ariaLabel: t('provider.facts.percentiles'),
                options: [
                  { value: 'p50', label: t('provider.facts.p50') },
                  { value: 'p50p90', label: t('provider.facts.p50p90') },
                ],
                onChange: (value) => stage({ percentiles: value }),
              }),
            ),
          ),
          /* The order the same list is read in. Its own row rather than a third checkbox: it
             is a choice of one, and the pane applies it inside each group the Host declared,
             so the "Standard / Flex / Not used" headings stay where they are. Drawn only when
             the answer carries the field, because a Host that predates the setting would drop
             the write and store what it already had. */
          sortSupported
            ? h(
                'div',
                { style: ROW_STYLE },
                h(
                  'div',
                  { style: ROW_INFO_STYLE },
                  h('span', { style: SUB_LABEL_STYLE }, t('provider.facts.sort')),
                  h('span', { style: HINT_STYLE }, t('provider.facts.sort.hint')),
                ),
                h(
                  'div',
                  { style: ROW_CONTROL_STYLE },
                  h(TierSelect, {
                    value: shown.sort,
                    disabled: factsBusy,
                    ariaLabel: t('provider.facts.sort'),
                    options: PROVIDER_SORTS.map((key) => ({
                      value: key,
                      label: t('provider.sort.' + key),
                    })),
                    onChange: (value) => stage({ sort: normalizeProviderSort(value) }),
                  }),
                ),
              )
            : /* Nothing to save until the Host is restarted on this version: the setting is a
                 config key, and a Host from before it would drop the write and store what it
                 already had. Saying so is better than an empty space where a control should be. */
              h(
                'p',
                { key: 'sort-pending', style: HINT_STYLE },
                t('provider.facts.sort.pending'),
              ),
          /* One Apply for the whole vocabulary: the flags, the percentiles and the order are
             one config write, because each write rebinds the relay and empties its listings. */
          h(
            'div',
            { style: ROW_STYLE },
            h('div', { style: ROW_INFO_STYLE }),
            h(
              'div',
              { style: ROW_CONTROL_STYLE },
              h(ActionButton, {
                label: factsBusy ? t('provider.facts.saving') : t('provider.facts.apply'),
                disabled: !dirty || factsBusy || busy !== null,
                onClick: runProviderFacts,
              }),
            ),
          ),
          factsError !== '' ? h('p', { role: 'alert', style: ALERT_STYLE }, factsError) : null,
          factsNotice !== ''
            ? h('p', { role: 'status', 'aria-live': 'polite', style: NOTICE_STYLE }, factsNotice)
            : null,
        );
      };

      /*
       * The optional OpenRouter `user` field.
       *
       * Its own section because it is neither a routing decision nor a display preference:
       * it decides what a third party receives about the person making the requests. Drawn
       * only when the Host reports the preference — a Host from before it would answer the
       * write with a 404, and a switch that cannot be saved must not be offered.
       */
      const renderUserTracking = () => {
        if (snapshot === null) return null;
        /* The switch is the write, so it is absent on a Host that would answer 404; the tab
           still explains what it would do and why it is not offered. */
        if (snapshot.userTracking.available !== true) {
          return h(
            'section',
            { style: sectionStyle() },
            h('h4', { style: H4_STYLE }, t('userTracking.caption')),
            h('p', { style: HINT_STYLE }, t('userTracking.unavailable')),
          );
        }
        const enabled = userTrackingPending === null ? snapshot.userTracking.enabled : userTrackingPending;
        const id = snapshot.userTracking.id;
        /* Three readings, and the middle one is why the identifier is printed at all: an
           optimistic "on" has no id yet — the write that mints it is still landing — and
           saying nothing about what will be sent is the ambiguity this section removes. */
        const detail = enabled
          ? id !== ''
            ? t('userTracking.on', { id: id })
            : t('userTracking.onPending')
          : t('userTracking.off');
        return h(
          'section',
          { style: sectionStyle() },
          h('h4', { style: H4_STYLE }, t('userTracking.caption')),
          h('p', { style: HINT_STYLE }, t('userTracking.hint')),
          h(
            'div',
            { style: USAGE_TOGGLE_ROW_STYLE },
            h(
              'label',
              { style: USAGE_TOGGLE_STYLE },
              h('input', {
                type: 'checkbox',
                checked: enabled,
                disabled: busy !== null,
                onChange: (event) => runUserTrackingToggle(event.target.checked),
              }),
              h('span', null, t('userTracking.toggle')),
            ),
          ),
          h('p', { style: HINT_STYLE }, detail),
          userTrackingError !== ''
            ? h('p', { role: 'alert', style: ALERT_STYLE }, userTrackingError)
            : null,
        );
      };

      /* ---------------------------------------------------------------- assembly */

      const selectTab = (id) => {
        setActiveTab(id);
        writeCachedTab(id);
      };
      const onSettingsTabKeyDown = (event, index) => {
        if (
          event.key !== 'ArrowLeft' &&
          event.key !== 'ArrowRight' &&
          event.key !== 'Home' &&
          event.key !== 'End'
        ) {
          return;
        }
        event.preventDefault();
        const last = SETTINGS_TAB_IDS.length - 1;
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : (index + (event.key === 'ArrowLeft' ? -1 : 1) + SETTINGS_TAB_IDS.length) %
                SETTINGS_TAB_IDS.length;
        selectTab(SETTINGS_TAB_IDS[next]);
        /* Focus follows the selection, as a tablist is expected to: the row stays one tab
           stop and the arrows walk it. React keeps the keyed buttons, so the next node is
           already in the DOM when the focus call lands. */
        const bar = event.currentTarget.parentElement;
        const focusTarget = bar !== null && bar.children.length > next ? bar.children[next] : null;
        if (focusTarget !== null && typeof focusTarget.focus === 'function') focusTarget.focus();
      };
      const tabBar = h(
        'div',
        { role: 'tablist', 'aria-label': t('settings.tabsAria'), style: SETTINGS_TAB_BAR_STYLE },
        SETTINGS_TAB_IDS.map((id, index) =>
          h(
            'button',
            {
              key: id,
              id: SETTINGS_TAB_ID_PREFIX + id,
              type: 'button',
              role: 'tab',
              'aria-selected': activeTab === id,
              'aria-controls': SETTINGS_TAB_PANEL_ID,
              tabIndex: activeTab === id ? 0 : -1,
              onClick: () => selectTab(id),
              onKeyDown: (event) => onSettingsTabKeyDown(event, index),
              style: settingsTabStyle(activeTab === id),
            },
            t('settings.tab.' + id),
          ),
        ),
      );
      /* One panel at a time, and each panel answers one question: money and recent traffic
         (Overview), profile defaults (Routing), base URLs and routes (Endpoints), the
         composer row (Provider list), what leaves the machine (Privacy). */
      const panelBody =
        activeTab === 'routing'
          ? h('div', { style: SETTINGS_TAB_STACK_STYLE }, renderRoutingDefaults())
          : activeTab === 'tools'
            ? h('div', { style: SETTINGS_TAB_STACK_STYLE }, h(ServerToolsPanel, { t: t }))
            : activeTab === 'endpoints'
            ? h('div', { style: SETTINGS_TAB_STACK_STYLE }, renderMounts(), renderRoutes())
            : activeTab === 'display'
              ? h('div', { style: SETTINGS_TAB_STACK_STYLE }, renderProviderFacts())
              : activeTab === 'privacy'
                ? h('div', { style: SETTINGS_TAB_STACK_STYLE }, renderUserTracking())
                : h('div', { style: SETTINGS_TAB_STACK_STYLE }, renderSavings(), renderRecent());
      const panel = h(
        'div',
        {
          role: 'tabpanel',
          id: SETTINGS_TAB_PANEL_ID,
          'aria-labelledby': SETTINGS_TAB_ID_PREFIX + activeTab,
          style: SETTINGS_TAB_PANEL_STYLE,
        },
        panelBody,
      );

      /* The tabs follow the snapshot, not the connection: a poll that fails mid-reload
         keeps the last snapshot (see the status poll), so every tab keeps the numbers it has
         under the offline banner instead of blanking for a second. Before the first answer
         there is nothing to tab between, so the page waits with the one-line hint it always
         had rather than drawing five empty panels. */
      return h(
        'section',
        { 'aria-label': t('card.regionAria'), style: PAGE_STYLE },
        header,
        chrome.intro ? h('p', { style: INTRO_STYLE }, t('page.intro')) : null,
        connection === 'offline' ? renderOffline() : null,
        snapshot !== null ? tabBar : null,
        actionError !== '' ? h('p', { role: 'alert', style: ALERT_STYLE }, actionError) : null,
        notice !== ''
          ? h('p', { role: 'status', 'aria-live': 'polite', style: NOTICE_STYLE }, notice)
          : null,
        snapshot !== null
          ? panel
          : connection === 'offline'
            ? null
            : h('p', { style: HINT_STYLE }, t('status.checking')),
      );
    }

    /* ------------------------------------------------------ provider-row extension */

    /**
     * Shared `/targets` reader for the provider-row strips. Every row mounts with the
     * settings page, so they all read one snapshot; writes re-read the truth instead of
     * trusting the response, because an attach can restart the relay mid-request.
     */
    function createTargetsFeed() {
      let state = { status: 'idle', origin: null, data: null };
      const listeners = new Set();
      const controllers = new Set();
      let inflight = null;

      const broadcast = (next) => {
        state = next;
        for (const listener of listeners) {
          try {
            listener();
          } catch (error) {
            /* one strip must never break its siblings */
          }
        }
      };

      const abortAll = () => {
        for (const controller of controllers) {
          try {
            controller.abort();
          } catch (error) {
            /* already settled */
          }
        }
        controllers.clear();
      };

      const request = async (url, timeoutMs) => {
        const controller = new AbortController();
        controllers.add(controller);
        const timer = setTimeout(() => {
          try {
            controller.abort();
          } catch (error) {
            /* already settled */
          }
        }, timeoutMs);
        try {
          return await fetch(url, {
            method: 'GET',
            mode: 'cors',
            cache: 'no-store',
            headers: { accept: 'application/json' },
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
          controllers.delete(controller);
        }
      };

      /**
       * `/health` on the one control API this page can address. There is nothing to
       * search: it is either on this origin or the Host row is not mounted.
       */
      const probe = async () => {
        try {
          const response = await request(controlUrl('/health'), PROBE_TIMEOUT_MS);
          if (!response.ok) return null;
          const payload = await readJsonSafe(response);
          return isPlainObject(payload) && payload.ok !== false ? CONTROL_BASE : null;
        } catch (error) {
          return null;
        }
      };

      /** `/targets` when the relay is usable for this extension, else null. */
      const readTargets = async (base) => {
        try {
          const prefix = typeof base === 'string' && base !== '' ? base : CONTROL_BASE;
          const response = await request(prefix + controlUrl('/targets'), STATUS_TIMEOUT_MS);
          if (!response.ok) return null;
          const data = normalizeTargets(await readJsonSafe(response));
          if (data === null || data.available !== true) return null;
          return data;
        } catch (error) {
          return null;
        }
      };

      const load = () => {
        if (inflight !== null) return inflight;
        inflight = (async () => {
          broadcast({ status: state.data === null ? 'loading' : 'ready', origin: state.origin, data: state.data });
          try {
            const origin = await probe();
            if (origin === null) {
              broadcast({ status: 'unavailable', origin: null, data: null });
              return null;
            }
            const data = await readTargets(origin);
            if (data === null) {
              broadcast({ status: 'unavailable', origin: null, data: null });
              return null;
            }
            broadcast({ status: 'ready', origin: origin, data: data });
            return { origin: origin, data: data };
          } catch (error) {
            broadcast({ status: 'unavailable', origin: null, data: null });
            return null;
          } finally {
            inflight = null;
          }
        })();
        return inflight;
      };

      return {
        subscribe(listener) {
          listeners.add(listener);
          if (listeners.size === 1) void load();
          return () => {
            listeners.delete(listener);
            if (listeners.size > 0) return;
            abortAll();
            inflight = null;
          };
        },
        snapshot() {
          return state;
        },
        /** Force a fresh probe + `/targets` read; used after a write lands. */
        load() {
          return load();
        },
        publish(origin, data) {
          broadcast({ status: 'ready', origin: origin, data: data });
        },
        probe,
        readTargets,
      };
    }

    /** Hard stop for the chip: a thrown render must leave the composer intact. */
    class ChipBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { failed: false };
      }

      static getDerivedStateFromError() {
        return { failed: true };
      }

      componentDidCatch(error, info) {
        try {
          if (typeof console !== 'undefined' && typeof console.error === 'function') {
            console.error('[dsh-openrouter-plus] composer tier chip render failed', error, info);
          }
        } catch (ignored) {
          /* logging must never throw out of an error boundary */
        }
      }

      render() {
        return this.state.failed === true ? null : this.props.children;
      }
    }

    /** Hard stop for the strip: a thrown render must leave the provider card intact. */
    class StripBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { failed: false };
      }

      static getDerivedStateFromError() {
        return { failed: true };
      }

      componentDidCatch(error, info) {
        try {
          if (typeof console !== 'undefined' && typeof console.error === 'function') {
            console.error('[dsh-openrouter-plus] provider-row strip render failed', error, info);
          }
        } catch (ignored) {
          /* logging must never throw out of an error boundary */
        }
      }

      render() {
        return this.state.failed === true ? null : this.props.children;
      }
    }

    /**
     * One provider row's relay switch. Rendered by the Models page for every saved row;
     * it answers only for the `llm-pi-ai` family and renders null for everything else,
     * when the relay is unreachable, and when the row has no usable upstream.
     */
    function ProviderRouteStrip(props) {
      const t = props.t;
      const feed = props.feed;
      const provider = isPlainObject(props.provider) ? props.provider : null;
      const route = provider === null ? '' : stringValue(provider.provider).trim();
      const isPiAi = provider !== null && stringValue(provider.settingsNs).trim() === PI_AI_NS;

      const [feedState, setFeedState] = React.useState(() => feed.snapshot());
      const [pending, setPending] = React.useState(null);
      const [error, setError] = React.useState('');
      const [providerChoice, setProviderChoice] = React.useState('');
      /* Live-model reconciliation: null when idle, otherwise the phase plus the
         preview the Host computed. The preview is what the user confirms, and it
         comes from the same planner the write runs. */
      const [sync, setSync] = React.useState(null);
      const [note, setNote] = React.useState('');

      const aliveRef = React.useRef(true);
      const lifetimeRef = React.useRef(null);
      const actionControllerRef = React.useRef(null);

      React.useEffect(() => {
        aliveRef.current = true;
        const lifetime = new AbortController();
        lifetimeRef.current = lifetime;
        return () => {
          aliveRef.current = false;
          try {
            lifetime.abort();
          } catch (error) {
            /* already aborted */
          }
          lifetimeRef.current = null;
          if (actionControllerRef.current !== null) {
            try {
              actionControllerRef.current.abort();
            } catch (error) {
              /* already settled */
            }
            actionControllerRef.current = null;
          }
        };
      }, []);

      /* Rows of other adapters never read the relay: they must stay untouched guests. */
      React.useEffect(() => {
        if (!isPiAi) return undefined;
        return feed.subscribe(() => setFeedState(feed.snapshot()));
      }, [feed, isPiAi]);

      /* The owner hands us a fresh directory object on every snapshot: derive the draft
         from the row's id, never from object identity, and drop local state when the row
         changes underneath us. */
      React.useEffect(() => {
        setPending(null);
        setError('');
        setSync(null);
        setNote('');
        setProviderChoice('');
      }, [route]);

      const data = feedState.data;
      if (!isPiAi || provider === null || route === '' || data === null) return null;

      const source = providerSourceOf(data, route);
      const own = relayTargetOf(data, route);
      const routed = own === null ? relayRouteOf(data, route) : null;
      /* Upstream to remember: the live row wins, then the adapter's default. A catalog row
         reports an empty baseURL (it resolves one from the installed catalog or an env
         var), and the default is the only endpoint the strip can honestly offer; a row
         with neither has nothing to repoint and renders no switch. */
      const storedUpstream = source === null ? '' : absoluteHttpURL(source.baseURL);
      const upstream =
        storedUpstream !== '' ? storedUpstream : absoluteHttpURL(stringValue(provider.defaultBaseURL));
      const currentProvider = own === null ? detectProviderFromUpstream(upstream) : providerKindForRoute(data, route);
      const selectedProvider = providerChoice || currentProvider;
      const name = stringValue(provider.displayName).trim() || route;
      const groupAria = t('strip.groupAria', { name: name });

      /*
       * Re-read the truth after a write. The first attempt after a cut usually lands on a
       * listener that is still rebinding, so retry with small gaps; each attempt is
       * cheap: `/health` then `/targets` on the origin that answered.
       */
      const reconcile = async () => {
        const gaps = RECONCILE_DELAYS_MS;
        for (let attempt = 0; attempt < gaps.length; attempt += 1) {
          await sleepUntil(gaps[attempt], lifetimeRef.current === null ? null : lifetimeRef.current.signal);
          if (!aliveRef.current) return null;
          const origin = await feed.probe(feedState.origin, attempt < gaps.length - 1);
          if (!aliveRef.current) return null;
          if (origin === null) continue;
          const next = await feed.readTargets(origin);
          if (!aliveRef.current) return null;
          if (next !== null) return { origin: origin, data: next };
        }
        return null;
      };

      /** An aborted write is the relay reloading, not a verdict; say so plainly. */
      const mutationMessage = (error) => (error && error.name === 'AbortError' ? t('strip.stalled') : errorMessage(t, error));

      const post = async (kind, body, explicitOrigin) => {
        const origin = explicitOrigin === undefined ? feedState.origin : explicitOrigin;
        if (origin === null || origin === undefined) throw new Error(t('offline.noReason'));
        const controller = new AbortController();
        actionControllerRef.current = controller;
        const timer = setTimeout(() => {
          try {
            controller.abort();
          } catch (error) {
            /* already settled */
          }
        }, MUTATION_TIMEOUT_MS);
        try {
          const response = await fetch(origin + CONTROL_PREFIX + '/routes/' + kind, {
            method: 'POST',
            mode: 'cors',
            cache: 'no-store',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              'x-oorp-client': CLIENT_HEADER,
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          const payload = await readJsonSafe(response);
          if (!response.ok) {
            const message = payloadErrorMessage(payload);
            throw new Error(message === '' ? t('error.http', { status: String(response.status) }) : message);
          }
          return payload;
        } finally {
          clearTimeout(timer);
          if (actionControllerRef.current === controller) actionControllerRef.current = null;
        }
      };

      /* Render the state the relay reports, never the intent: a rejected or cut call can
         still have changed the config, so the re-read decides between success and error. */
      const attach = async (kind = selectedProvider) => {
        if (pending !== null || upstream === '') return;
        /* No tier on the way in: the target is the bare mount and the tier is chosen per
           Session, so attaching never pins one. */
        const body = { route: route, upstream: own !== null && own.upstream !== '' ? own.upstream : upstream, provider: kind };
        if (own !== null) body.id = own.id;
        setPending('attach');
        setError('');
        let failure = '';
        try {
          await post('attach', body);
        } catch (exception) {
          failure = mutationMessage(exception);
        }
        let found = await reconcile();
        let backed = found !== null && relayTargetOf(found.data, route) !== null && providerKindForRoute(found.data, route) === kind;
        if (found !== null) feed.publish(found.origin, found.data);
        if (!backed) {
          /* The target write already landed, so this second attempt reuses it without
             touching our config again (no reload) and normally completes cleanly. The
             relay may have rebounded to another documented port, so aim at the origin
             the re-read just found. */
          try {
            await post('attach', body, found === null ? undefined : found.origin);
          } catch (exception) {
            failure = mutationMessage(exception);
          }
          found = await reconcile();
          if (found !== null) feed.publish(found.origin, found.data);
          backed = found !== null && relayTargetOf(found.data, route) !== null && providerKindForRoute(found.data, route) === kind;
        }
        if (!aliveRef.current) return;
        if (backed) {
          setProviderChoice('');
          setError('');
        } else {
          setProviderChoice('');
          setError(t('providers.actionFailed', { message: failure !== '' ? failure : t('strip.stalled') }));
        }
        setPending(null);
      };

      /* Detach restores the row instead of deleting the target: the endpoint stays
         registered for a later re-attach, so success means this route no longer links
         to one. A re-read that cannot reach the relay is "unknown" — one idempotent
         retry, then the error line. */
      const detach = async () => {
        if (pending !== null || own === null) return;
        const body = { route: route, id: own.id };
        setPending('detach');
        setError('');
        let failure = '';
        try {
          await post('detach', body);
        } catch (exception) {
          failure = mutationMessage(exception);
        }
        let found = await reconcile();
        let attached = found === null || relayTargetOf(found.data, route) !== null;
        if (found !== null) feed.publish(found.origin, found.data);
        if (attached) {
          try {
            await post('detach', body, found === null ? undefined : found.origin);
          } catch (exception) {
            failure = mutationMessage(exception);
          }
          found = await reconcile();
          if (found !== null) feed.publish(found.origin, found.data);
          attached = found === null || relayTargetOf(found.data, route) !== null;
        }
        if (!aliveRef.current) return;
        if (attached) {
          setError(t('providers.actionFailed', { message: failure !== '' ? failure : t('strip.stalled') }));
        } else {
          setError('');
        }
        setPending(null);
      };

      /* ── live model picker ───────────────────────────────────────────────
         The Models page's own "Fetch available models" is answered from the pi-ai
         snapshot for any catalog-backed route, and it answers *before* it reads that
         route's baseURL — so it can never show a model OpenRouter published after
         pi-ai was released. This reads the row's own endpoint instead, lists what it
         reports, and adds only the models the user ticks. */
      const modelEndpoint = upstream;

      const readModels = async () => {
        if (pending !== null || (sync !== null && sync.phase !== 'ready')) return;
        const origin = feedState.origin;
        if (origin === null || origin === undefined) {
          setError(t('offline.noReason'));
          return;
        }
        setSync({ phase: 'reading', models: [], selected: [], removed: [], present: 0 });
        setError('');
        setNote('');
        const controller = new AbortController();
        actionControllerRef.current = controller;
        const timer = setTimeout(() => {
          try {
            controller.abort();
          } catch (exception) {
            /* already settled */
          }
        }, MUTATION_TIMEOUT_MS);
        try {
          const url =
            origin + CONTROL_PREFIX + '/models?route=' + encodeURIComponent(route) +
            '&upstream=' + encodeURIComponent(modelEndpoint);
          const response = await fetch(url, {
            method: 'GET',
            mode: 'cors',
            cache: 'no-store',
            headers: { accept: 'application/json' },
            signal: controller.signal,
          });
          const payload = await readJsonSafe(response);
          if (!response.ok) {
            const message = payloadErrorMessage(payload);
            throw new Error(message === '' ? t('error.http', { status: String(response.status) }) : message);
          }
          if (!aliveRef.current) return;
          const models = Array.isArray(payload.models) ? payload.models : [];
          setSync({
            phase: 'ready',
            models: models,
            /* Existing models start ticked (they are in the route); new ones start
               clear, so the list reads as the route's current contents plus what is
               on offer. Unticking an existing model marks it for removal. */
            selected: [],
            removed: [],
            present: models.filter((model) => model.inRoute === true).length,
          });
        } catch (exception) {
          if (!aliveRef.current) return;
          setSync(null);
          setError(mutationMessage(exception));
        } finally {
          clearTimeout(timer);
          if (actionControllerRef.current === controller) actionControllerRef.current = null;
        }
      };

      const toggleModel = (id, inRoute) => {
        setSync((current) => {
          if (current === null || current.phase !== 'ready') return current;
          /* One list, two directions: a model already in the route is unticked into
             `removed`, a model on offer is ticked into `selected`. */
          if (inRoute === true) {
            const removed = current.removed.includes(id)
              ? current.removed.filter((value) => value !== id)
              : [...current.removed, id];
            return { ...current, removed: removed };
          }
          const selected = current.selected.includes(id)
            ? current.selected.filter((value) => value !== id)
            : [...current.selected, id];
          return { ...current, selected: selected };
        });
      };

      const applyModels = async () => {
        if (sync === null || sync.phase !== 'ready') return;
        if (sync.selected.length === 0 && sync.removed.length === 0) {
          setError(t('sync.noneSelected'));
          return;
        }
        const origin = feedState.origin;
        if (origin === null || origin === undefined) {
          setError(t('offline.noReason'));
          return;
        }
        const chosen = [...sync.selected];
        const dropped = [...sync.removed];
        setSync({ ...sync, phase: 'writing' });
        setError('');
        let failure = '';
        const controller = new AbortController();
        actionControllerRef.current = controller;
        const timer = setTimeout(() => {
          try {
            controller.abort();
          } catch (exception) {
            /* already settled */
          }
        }, MUTATION_TIMEOUT_MS);
        try {
          const response = await fetch(origin + CONTROL_PREFIX + '/models/add', {
            method: 'POST',
            mode: 'cors',
            cache: 'no-store',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              'x-oorp-client': CLIENT_HEADER,
            },
            body: JSON.stringify({
              route: route,
              upstream: modelEndpoint,
              models: chosen,
              remove: dropped,
              confirmRemove: dropped.length > 0,
            }),
            signal: controller.signal,
          });
          const payload = await readJsonSafe(response);
          if (!response.ok) {
            const message = payloadErrorMessage(payload);
            throw new Error(message === '' ? t('error.http', { status: String(response.status) }) : message);
          }
          if (!aliveRef.current) return;
          setNote(t('sync.done', {
            added: String(Array.isArray(payload.added) ? payload.added.length : 0),
            removed: String(Array.isArray(payload.removed) ? payload.removed.length : 0),
          }));
        } catch (exception) {
          failure = mutationMessage(exception);
        } finally {
          clearTimeout(timer);
          if (actionControllerRef.current === controller) actionControllerRef.current = null;
        }
        /* The write changed the route, so the card's snapshot is stale either way. */
        const found = await reconcile();
        if (found !== null) feed.publish(found.origin, found.data);
        if (!aliveRef.current) return;
        if (failure === '') {
          setSync(null);
        } else {
          setSync({ ...sync, phase: 'ready', selected: chosen, removed: dropped });
          setError(failure);
        }
      };

      const errorLine = error === '' ? null : h('p', { role: 'alert', style: ALERT_STYLE }, error);

      /* A legacy leg (`<origin>/<tier>/v1`) predates targets: it still reaches the relay,
         but there is no stored endpoint to restore the row to, so it is shown read-only. */
      if (own === null && routed !== null) {
        return h(
          'div',
          { role: 'group', 'aria-label': groupAria, style: STRIP_STYLE },
          h(
            'span',
            { role: 'status', 'aria-live': 'polite', style: STRIP_STATUS_STYLE },
            h('span', null, t('strip.routed')),
            h('span', { style: BADGE_STYLE }, t('preset.' + (presetFromLegacyTier(routed.tier) ?? 'none'))),
          ),
          errorLine,
        );
      }

      /* No stored row and no default: there is nothing this extension can repoint, and an
         attach would need a route the config does not have yet. */
      if (own === null && (source === null || upstream === '')) return null;

      /*
       * One check, and no tier chooser here: ticking it points this provider row at the
       * relay's bare per-endpoint mount, and the tier is then chosen per Session in the
       * composer chip. That is what keeps this feature from minting a provider row per
       * tier — the check exposes the tiers, the chip picks one, nothing else is created.
       */
      const ticked = own !== null;
      const busyLabel = pending === 'attach' ? t('strip.applying') : pending === 'detach' ? t('strip.detaching') : '';

      /*
       * The live-model picker belongs to "OpenRouter Plus is on for this row", not to the
       * pi-ai adapter in general: a row that is not routed through the relay shows the
       * switch and nothing else. That keeps this plugin's surface on the rows the operator
       * actually opted in, instead of decorating every `llm-pi-ai` card with a button that
       * edits a list this plugin is not otherwise part of.
       */
      const canSyncModels = ticked && modelEndpoint !== '';

      return h(
        'div',
        {
          role: 'group',
          'aria-label': groupAria,
          'aria-busy': pending === null ? undefined : 'true',
          style: STRIP_STYLE,
        },
        h(
          'label',
          { style: STRIP_LABEL_STYLE },
          h('input', {
            type: 'checkbox',
            checked: ticked,
            disabled: pending !== null,
            style: { margin: 0 },
            onChange: () => {
              if (error !== '') setError('');
              /* Switching the row changes which endpoint the list would describe, so a
                 panel from the previous posture is never carried across. */
              if (sync !== null) setSync(null);
              void (ticked ? detach() : attach(selectedProvider));
            },
          }),
          h('span', null, t('strip.route')),
        ),
        h('label', null, t('provider.kind'), ' ', h('select', {
          value: selectedProvider, disabled: pending !== null,
          onChange: (event) => { const value = event.target.value; setProviderChoice(value); if (ticked && value !== currentProvider) void attach(value); },
        }, h('option', { value: PROVIDER_OPENROUTER }, t('provider.kind.openrouter')),
           h('option', { value: PROVIDER_ROUTERPLUS }, t('provider.kind.routerplus')))),
        pending === null
          ? null
          : h('span', { role: 'status', 'aria-live': 'polite', style: STRIP_HINT_STYLE }, busyLabel),
        h('p', { style: STRIP_HINT_STYLE }, selectedProvider === PROVIDER_ROUTERPLUS ? t(ticked ? 'strip.routerplusHint' : 'strip.routerplusPendingHint') : ticked ? t('strip.routedHint') : t('strip.tierHint')),
        canSyncModels
          ? h(
              'div',
              { style: STRIP_ACTIONS_STYLE },
              h(ActionButton, {
                label: sync !== null && sync.phase === 'reading' ? t('sync.reading') : t('sync.action'),
                title: t('sync.hint'),
                ariaLabel: t('sync.aria', { name: name }),
                disabled: pending !== null || (sync !== null && sync.phase === 'writing'),
                onClick: () => {
                  void readModels();
                },
              }),
            )
          : null,
        /* The picker: every model the endpoint reports, with the ones this route
           already declares marked so they are not offered twice. It is offered, and it
           writes, only while the row is routed through OpenRouter Plus. */
        canSyncModels && sync !== null && sync.phase !== 'reading' && sync.models.length > 0
          ? h(SyncPicker, {
              t: t,
              name: name,
              models: sync.models,
              selected: sync.selected,
              removed: sync.removed,
              present: sync.present,
              busy: sync.phase === 'writing',
              onToggle: toggleModel,
              onApply: () => {
                void applyModels();
              },
              onCancel: () => setSync(null),
            })
          : null,
        note === ''
          ? null
          : h('p', { role: 'status', 'aria-live': 'polite', style: STRIP_HINT_STYLE }, note),
        errorLine,
      );
    }

    /**
     * The live-model checklist.
     *
     * A route can point at an endpoint that reports hundreds of models, so the list
     * is filtered rather than paginated, and the ids already declared stay visible
     * and unticked (they are marked "added") so the user can see both what they have
     * and what is on offer without the two lists diverging.
     */
    function SyncPicker(props) {
      const t = props.t;
      const [filter, setFilter] = React.useState('');
      const needle = filter.trim().toLowerCase();
      const visible = needle === ''
        ? props.models
        : props.models.filter((model) => String(model.id).toLowerCase().includes(needle)
            || String(model.name || '').toLowerCase().includes(needle));
      const selectedCount = props.selected.length;
      const shown = visible.slice(0, PICKER_LIMIT);

      return h(
        'div',
        {
          role: 'group',
          'aria-label': t('sync.panelAria', { name: props.name }),
          'aria-busy': props.busy ? 'true' : undefined,
          style: STRIP_PICKER_STYLE,
        },
        h('p', { style: { margin: 0, color: COLORS.primary, font: FONTS.tiny } }, t('sync.legend', {
          count: String(props.models.length),
          present: String(props.present),
        })),
        h('input', {
          type: 'search',
          value: filter,
          placeholder: t('sync.filter'),
          'aria-label': t('sync.filter'),
          disabled: props.busy,
          onChange: (event) => setFilter(event.target.value),
          style: PICKER_FILTER_STYLE,
        }),
        h(
          'div',
          { style: PICKER_LIST_STYLE },
          visible.length === 0
            ? h('p', { style: STRIP_HINT_STYLE }, t('sync.noMatch'))
            : visible.length > shown.length
              ? h('p', { style: STRIP_HINT_STYLE }, t('sync.truncated', {
                  shown: String(shown.length),
                  total: String(visible.length),
                }))
              : null,
          shown.map((model) => {
            const id = String(model.id);
            const inRoute = model.inRoute === true;
            const removing = inRoute && props.removed.includes(id);
            const ticking = !inRoute && props.selected.includes(id);
            return h(
              'label',
              { key: id, style: removing ? PICKER_ROW_REMOVING_STYLE : inRoute ? PICKER_ROW_ADDED_STYLE : PICKER_ROW_STYLE },
              h('input', {
                type: 'checkbox',
                /* Ticked means "in the route after Apply": present and not dropped,
                   or chosen from the catalogue. Unticking an existing model removes it,
                   so this is one list with two directions rather than an add-only list. */
                checked: inRoute ? !removing : ticking,
                disabled: props.busy,
                style: { margin: 0, flex: '0 0 auto' },
                onChange: () => props.onToggle(id, inRoute),
              }),
              h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } }, id),
              removing
                ? h('span', { style: PICKER_REMOVE_BADGE_STYLE }, t('sync.willRemove'))
                : inRoute
                  ? h('span', { style: PICKER_BADGE_STYLE }, t('sync.already'))
                  : null,
            );
          }),
        ),
        h(
          'div',
          { style: STRIP_ACTIONS_STYLE },
          h(ActionButton, {
            label: props.busy ? t('sync.writing') : t('sync.apply'),
            title: t('sync.selected', {
              added: String(selectedCount),
              removed: String(props.removed.length),
            }),
            disabled: props.busy || (selectedCount === 0 && props.removed.length === 0),
            onClick: props.onApply,
          }),
          h('span', { style: STRIP_STATUS_STYLE }, t('sync.selected', {
            added: String(selectedCount),
            removed: String(props.removed.length),
          })),
          h(ActionButton, {
            label: t('sync.cancel'),
            disabled: props.busy,
            onClick: props.onCancel,
          }),
        ),
      );
    }

    /** One row inside the chip's menu: a tier preset, a precision floor, or an endpoint. */
    function ChipOption(props) {
      const [hovered, setHovered] = React.useState(false);
      const selected = props.selected === true;
      const disabled = props.disabled === true;
      /* A precision or provider row names its trade on a second line; a preset row is one
         line and must render exactly as it did before the other facets existed. */
      const hint = stringValue(props.hint).trim();
      const stacked = hint !== '';
      const attrs = {
        type: 'button',
        role: 'option',
        'aria-selected': selected,
        disabled: disabled,
        onMouseEnter: () => setHovered(true),
        onMouseLeave: () => setHovered(false),
        onClick: disabled ? undefined : props.onClick,
        style: chipOptionStyle({
          hovered: hovered,
          selected: selected,
          disabled: disabled,
          wrapped: stacked,
          quiet: props.unavailable === true,
        }),
      };
      if (props.kind === 'precision') attrs['data-precision'] = props.value;
      else if (props.kind === 'provider') {
        attrs['data-provider'] = props.value;
        /* An endpoint outside Standard routing is drawn quiet and says so in the DOM, so a
           stylesheet or a test can see the distinction the ink already draws. */
        if (props.unavailable === true) attrs['data-unavailable'] = 'true';
      } else if (props.kind === 'tools') attrs['data-tool'] = props.value;
      else attrs['data-preset'] = props.value;
      return h(
        'button',
        attrs,
        stacked
          ? h(
              'span',
              { style: CHIP_OPTION_STACK_STYLE },
              h('span', null, props.label),
              h('span', { style: CHIP_OPTION_HINT_STYLE }, hint),
            )
          : h('span', null, props.label),
        selected
          ? h(
              'span',
              { 'aria-hidden': 'true', style: { flex: '0 0 auto', color: COLORS.secondary } },
              '\u2713',
            )
          : null,
      );
    }

    /**
     * One cell of the root pane: the label of what it sets on the left, the value the
     * Session currently runs on in the tertiary tone on the right, and a chevron saying it
     * opens a list. It is the whole navigation of the two-level menu — pressing it drills
     * in, Escape comes back out.
     *
     * A disabled cell is one a pin already decided: it keeps drawing both halves — that is
     * how the endpoint's own tier and precision stay readable — but the button is disabled,
     * so a press cannot open a list whose pick the relay would ignore.
     */
    function ChipCell(props) {
      const [hovered, setHovered] = React.useState(false);
      const [focused, setFocused] = React.useState(false);
      const disabled = props.disabled === true;
      return h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          ref: props.cellRef,
          'aria-label': props.ariaLabel,
          disabled: disabled,
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
          onFocus: () => setFocused(true),
          onBlur: () => setFocused(false),
          onClick: disabled ? undefined : props.onClick,
          style: chipCellStyle({ hovered: hovered, focused: focused, disabled: disabled }),
        },
        h('span', { style: CHIP_CELL_LABEL_STYLE }, props.label),
        h('span', { style: CHIP_CELL_VALUE_STYLE }, props.value),
        h('span', { 'aria-hidden': 'true', style: CHIP_CELL_CHEVRON_STYLE }, '\u25b8'),
      );
    }

    /**
     * The composer's routing chip: one trigger, one two-level menu.
     *
     * It changes the *Session*, not the provider row: the relay applies the preset to the
     * request body on the way out, so switching is a runtime choice like `reasoningEffort`
     * and never mints a provider route per preset. The preset is an outcome; the precision
     * floor is a constraint on which endpoints that outcome may land on; the provider pin is
     * the endpoint itself, which outranks both. All three are set from one popover, shaped
     * like the composer's model picker: the root pane is a row of cells ("Tier — Cheapest ›",
     * "Precision — ≥8-bit ›", "Provider — Auto ›") and a cell drills into its own list.
     * Escape and Shift+Tab step back out to the root before closing. There is still exactly
     * one control in the composer.
     *
     * Unlike the model picker, a pick returns to the root pane and leaves the popover open,
     * so all three facets can be set in one visit; it closes on an outside press, Escape from
     * the root pane, or the trigger itself.
     *
     * This chip talks to the Host's `/tier`, `/precision`, `/providers` and `/provider` APIs
     * and nothing else; it writes no provider configuration, never touches the settings
     * draft, and renders nothing unless the Session runs on a row mounted from one of our
     * targets.
     *
     * A blank Session has no durable `modelSelection` yet (the projection stays
     * `{lastUsed: null, next: null}` until its first message), so keying the chip off the
     * projection alone left it invisible exactly where choosing a tier first matters. The
     * shared `ModelDirectory` both composer entries render from is the fallback: its
     * `current` already holds the resolved default (provider, model, effort) and its
     * `pending` the in-flight choice.
     */
    /**
     * Whether the RouterPlus chip can read Session state from the Host. An empty origin
     * is the normal same-origin case, so only a missing origin means the control API is
     * unavailable. A missing Session id has nothing to read.
     */
    function routerPlusChipReadable(feedState, isRouterPlus, sessionId) {
      return isRouterPlus === true
        && feedState !== null && typeof feedState === 'object'
        && typeof feedState.origin === 'string'
        && typeof sessionId === 'string' && sessionId !== '';
    }

    function TierChip(props) {
      const t = props.t;
      const feed = props.feed;
      const sessionId = props.sessionId;
      const resolveDirectory = props.resolveDirectory;
      const useProjection = props.useProjection;

      /* The shared directory lazily fails loud for an unknown Session; a chip must never be
         the thing that takes the composer down, so an unresolvable Session reads as "no
         directory" and the chip falls back to the durable projection alone. */
      const directory = (() => {
        if (typeof resolveDirectory !== 'function' || sessionId === undefined || sessionId === null) return null;
        try {
          const found = resolveDirectory(sessionId);
          return found === undefined ? null : found;
        } catch (error) {
          return null;
        }
      })();
      const directoryStore =
        directory !== null && directory.store !== null && directory.store !== undefined
          && typeof directory.store.getSnapshot === 'function'
          ? directory.store
          : null;

      const [directoryState, setDirectoryState] = React.useState(() =>
        directoryStore === null ? null : directoryStore.getSnapshot(),
      );

      React.useEffect(() => {
        if (directoryStore === null) return undefined;
        setDirectoryState(directoryStore.getSnapshot());
        return directoryStore.subscribe(() => setDirectoryState(directoryStore.getSnapshot()));
      }, [directoryStore]);

      const projection = typeof useProjection === 'function' ? useProjection('modelSelection') : undefined;
      const selection = firstSelection([
        isPlainObject(projection) ? projection.next : null,
        isPlainObject(directoryState) ? directoryState.pending : null,
        isPlainObject(projection) ? projection.lastUsed : null,
        isPlainObject(directoryState) ? directoryState.current : null,
      ]);
      const providerKey = selection === null ? '' : selection.provider;
      const modelKey = selection === null ? '' : selection.model;

      const [feedState, setFeedState] = React.useState(() => feed.snapshot());
      const routeProvider = providerKindForRoute(feedState.data, providerKey);
      const isRouterPlus = routeProvider === PROVIDER_ROUTERPLUS;
      const [open, setOpen] = React.useState(false);
      const [hovered, setHovered] = React.useState(false);
      const [focused, setFocused] = React.useState(false);
      /* Which pane the menu shows. It always opens on the root cells — never straight into
         a list — and a cell drills into `tier`, `precision` or `provider`; Escape and
         Shift+Tab come back. */
      const [pane, setPane] = React.useState(CHIP_PANE_ROOT);
      const [pendingTier, setPendingTier] = React.useState(null);
      const [pendingPrecision, setPendingPrecision] = React.useState(null);
      /* `null` is idle; a tag is a pin being written; `''` is a clear being written. A
         confirmed pick and a pending one differ only in which state reads the value, which
         is what keeps the cells and the badge optimistic without a second copy of them. */
      const [pendingProvider, setPendingProvider] = React.useState(null);
      /* `undefined` is idle; `null` is a pending hand-back to the profile default; an
         array is a pending set. The Tools pane is multi-select, so the pending value is
         the whole set rather than one row. */
      const [pendingTools, setPendingTools] = React.useState(undefined);
      const [error, setError] = React.useState('');
      const [anchor, setAnchor] = React.useState(null);
      /* What the Host reports for this Session: `{ preset, chosen, default }`. `chosen` is
         empty until the Session picks a preset, and then it follows the profile default. */
      const [tierState, setTierState] = React.useState(null);
      /* `{ floor, includeUnknown, allow, inherited }`, or null before (or instead of) an
         answer. Null is not an error state: the chip then badges `any`, which hides the
         second half, so a Host from before this feature looks exactly like the old chip. */
      const [precisionState, setPrecisionState] = React.useState(null);
      /* `{ provider, chosen, model, available }`: the endpoint this Session pins, or null for
         none. Null is also what an older Host's 404 leaves behind, which is why the Provider
         cell falls back to `Auto` rather than to an error. */
      const [providerState, setProviderState] = React.useState(null);
      /* `{ catalog, default, parameters, chosen, effective, inherited, catalogError }`, or
         null before (or instead of) an answer. Null is also what an older Host's 404
         leaves behind, which is why the Tools cell is absent rather than an error. */
      const [toolsState, setToolsState] = React.useState(null);
      const [rpState, setRpState] = React.useState(null);
      const [promptPrice, setPromptPrice] = React.useState('');
      const [completionPrice, setCompletionPrice] = React.useState('');
      /* This model's endpoints, or the empty list before (or instead of) an answer — the
         Provider pane still opens and still holds the row that clears a pin. */
      const [providerList, setProviderList] = React.useState(EMPTY_PROVIDER_LIST);
      /* Which facts the endpoint rows state. Read once per origin: it is a profile-wide
         preference, not Session state, so it does not change with the model. The default is
         what the row stated before the preference existed, which is also what a Host that
         predates the route answers — a missing answer must not thin the menu. */
      const [providerFacts, setProviderFacts] = React.useState(DEFAULT_PROVIDER_FACTS);
      /* What the endpoint pane's search box holds. It is view state, not preference: it dies
         with the menu, so a menu opened tomorrow lists everything again. */
      const [providerQuery, setProviderQuery] = React.useState('');
      /* Focus is state, not CSS: these controls are styled inline, and an input with no visible
         focus ring is unusable from the keyboard. */
      const [searchFocused, setSearchFocused] = React.useState(false);

      const chipRef = React.useRef(null);
      const menuRef = React.useRef(null);
      const tierCellRef = React.useRef(null);
      const precisionCellRef = React.useRef(null);
      const providerCellRef = React.useRef(null);
      const toolsCellRef = React.useRef(null);
      /* The provider pane's read while it is open, and the model whose list the state holds:
         one read at a time, and a late answer for a model the composer has since left is
         dropped rather than written over the new model's rows. */
      const providerRefreshRef = React.useRef(null);
      /* The server-tools read while the Tools pane is open. */
      const toolsRefreshRef = React.useRef(null);
      const providerModelRef = React.useRef('');
      /* Reads are numbered as they start and applied in that order only: the mount read and
         the pane's read can be open at once, and the slower one must not paint over the newer
         answer — an anonymous mount read landing after an authenticated refresh would put the
         keyless rows back. */
      const providerSeqRef = React.useRef(0);
      const providerAppliedRef = React.useRef(0);
      /* The rows actually on screen, readable from a callback that was closed over an older
         render — the pane's read needs the list as it is when the answer lands, not as it was
         when the pane opened. */
      const providerListRef = React.useRef(EMPTY_PROVIDER_LIST);
      const applyProviderList = (next) => {
        providerListRef.current = next;
        if (aliveRef.current) setProviderList(next);
      };
      /* The cell each drilled pane hands its keyboard back to, by pane id. */
      const cellRefs = { tier: tierCellRef, routing: tierCellRef, precision: precisionCellRef, provider: providerCellRef, tools: toolsCellRef };
      /* Where the next render should put the keyboard: the cell that opened the drilled
         pane, or the list of the pane just entered. The model picker works the same way. */
      const pendingFocusRef = React.useRef(null);
      const aliveRef = React.useRef(true);
      const lifetimeRef = React.useRef(null);
      const actionRef = React.useRef(null);

      React.useEffect(() => {
        aliveRef.current = true;
        const lifetime = new AbortController();
        lifetimeRef.current = lifetime;
        return () => {
          aliveRef.current = false;
          try {
            lifetime.abort();
          } catch (error) {
            /* already aborted */
          }
          lifetimeRef.current = null;
          if (actionRef.current !== null) {
            try {
              actionRef.current.abort();
            } catch (error) {
              /* already settled */
            }
            actionRef.current = null;
          }
          if (providerRefreshRef.current !== null) {
            try {
              providerRefreshRef.current.abort();
            } catch (error) {
              /* already settled */
            }
            providerRefreshRef.current = null;
          }
          if (toolsRefreshRef.current !== null) {
            try {
              toolsRefreshRef.current.abort();
            } catch (error) {
              /* already settled */
            }
            toolsRefreshRef.current = null;
          }
        };
      }, []);

      React.useEffect(() => {
        return feed.subscribe(() => setFeedState(feed.snapshot()));
      }, [feed]);

      React.useEffect(() => {
        setRpState(null);
        if (!routerPlusChipReadable(feedState, isRouterPlus, sessionId)) return undefined;
        setToolsState(null);
        applyProviderList(EMPTY_PROVIDER_LIST);
        setPromptPrice('');
        setCompletionPrice('');
        const controller = new AbortController();
        const origin = feedState.origin;
        const read = async (path) => {
          try {
            const response = await fetch(origin + CONTROL_PREFIX + path, { method: 'GET', mode: 'cors', cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal });
            return response.ok ? await readJsonSafe(response) : null;
          } catch (error) { return null; }
        };
        void read('/routerplus/routing?session=' + encodeURIComponent(sessionId) + '&model=' + encodeURIComponent(modelKey)).then((payload) => {
          if (controller.signal.aborted) return;
          const routing = normalizeRouterPlusRoutingState(payload);
          setRpState(routing);
          const cap = routing === null ? null : routing.maxPrice;
          setPromptPrice(cap && cap.prompt !== undefined ? String(cap.prompt) : '');
          setCompletionPrice(cap && cap.completion !== undefined ? String(cap.completion) : '');
        });
        void read('/providers?model=' + encodeURIComponent(modelKey) + '&provider=routerplus').then((payload) => {
          if (!controller.signal.aborted) applyProviderList(payload === null ? EMPTY_PROVIDER_LIST : normalizeProviderList(payload));
        });
        void read('/server-tools' + toolsQuery(sessionId, PROVIDER_ROUTERPLUS)).then((payload) => {
          if (!controller.signal.aborted) setToolsState(normalizeToolsState(payload, PROVIDER_ROUTERPLUS));
        });
        return () => controller.abort();
      }, [isRouterPlus, feedState.origin, sessionId, modelKey, providerKey]);

      /* A different provider is a different route: drop the open menu, the pending
         effort and the failure, and re-measure on the next open. */
      React.useEffect(() => {
        setOpen(false);
        setPane(CHIP_PANE_ROOT);
        setPendingTier(null);
        setPendingPrecision(null);
        setPendingProvider(null);
        setPendingTools(undefined);
        setProviderQuery('');
        setError('');
        setAnchor(null);
      }, [providerKey, routeProvider]);

      /*
       * Read this Session's preset from the Host. It is Session state, not config, so it
       * is fetched rather than derived from the provider row; a Session that never chose
       * one answers `chosen: null` and follows the profile default. Re-read when the relay
       * address changes, since a rebind means the Host plugin may have restarted.
       */
      React.useEffect(() => {
        const origin = feedState.origin;
        if (isRouterPlus) return undefined;
        if (origin === null || typeof sessionId !== 'string' || sessionId === '') {
          setTierState(null);
          return undefined;
        }
        const controller = new AbortController();
        void (async () => {
          try {
            const response = await fetch(
              origin + CONTROL_PREFIX + '/tier?session=' + encodeURIComponent(sessionId),
              { method: 'GET', mode: 'cors', cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal },
            );
            const payload = await readJsonSafe(response);
            if (!response.ok) return;
            const next = normalizePresetState(payload);
            if (next !== null && aliveRef.current) setTierState(next);
          } catch (error) {
            /* A chip must never be the thing that breaks the composer: no answer simply
               leaves the badge on its "no tier" fallback. */
          }
        })();
        return () => {
          try {
            controller.abort();
          } catch (error) {
            /* already aborted */
          }
        };
      }, [feedState.origin, sessionId, isRouterPlus]);

      /*
       * Read this Session's precision floor beside its preset, in a request of its own. The
       * two are independent on purpose: a failed floor fetch leaves the preset badge (and
       * the whole chip) exactly as released, and a failed preset fetch does not hide the
       * floor. `null` here is the `any` fallback, never a rendering error.
       */
      React.useEffect(() => {
        const origin = feedState.origin;
        if (isRouterPlus) return undefined;
        if (origin === null || typeof sessionId !== 'string' || sessionId === '') {
          setPrecisionState(null);
          return undefined;
        }
        const controller = new AbortController();
        void (async () => {
          try {
            const response = await fetch(
              origin + CONTROL_PREFIX + '/precision?session=' + encodeURIComponent(sessionId),
              { method: 'GET', mode: 'cors', cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal },
            );
            const payload = await readJsonSafe(response);
            if (!response.ok) return;
            const next = normalizePrecisionState(payload);
            if (next !== null && aliveRef.current) setPrecisionState(next);
          } catch (error) {
            /* No answer leaves the badge on `any`: the chip still draws and still switches. */
          }
        })();
        return () => {
          try {
            controller.abort();
          } catch (error) {
            /* already aborted */
          }
        };
      }, [feedState.origin, sessionId, isRouterPlus]);

      /*
       * Read this Session's pinned endpoint beside its preset and its floor. A pin is the
       * strongest of the three — it overrides both — so a failed read must leave the chip
       * exactly as released rather than guess an endpoint; `null` here is "no pin", which
       * is what the chip already renders with no answer at all.
       */
      React.useEffect(() => {
        const origin = feedState.origin;
        if (isRouterPlus) return undefined;
        if (origin === null || typeof sessionId !== 'string' || sessionId === '') {
          setProviderState(null);
          return undefined;
        }
        const controller = new AbortController();
        void (async () => {
          try {
            const response = await fetch(
              origin + CONTROL_PREFIX + '/provider?session=' + encodeURIComponent(sessionId),
              { method: 'GET', mode: 'cors', cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal },
            );
            const payload = await readJsonSafe(response);
            if (!response.ok) return;
            const next = normalizeProviderState(payload);
            if (next !== null && aliveRef.current) setProviderState(next);
          } catch (error) {
            /* No answer leaves the Provider cell on `Auto`: the chip still draws. */
          }
        })();
        return () => {
          try {
            controller.abort();
          } catch (error) {
            /* already aborted */
          }
        };
      }, [feedState.origin, sessionId, isRouterPlus]);

      /*
       * Read this Session's server tools beside its preset, floor and pin. A Host that
       * predates the route answers 404, which leaves `toolsState` null and the chip
       * exactly as released (no Tools cell). A failed read is not an error state for the
       * same reason: the configured tools still ride requests, the menu just cannot show
       * them.
       */
      React.useEffect(() => {
        const origin = feedState.origin;
        if (isRouterPlus) return undefined;
        if (origin === null || typeof sessionId !== 'string' || sessionId === '') {
          setToolsState(null);
          return undefined;
        }
        const controller = new AbortController();
        void (async () => {
          try {
            const response = await fetch(
              origin + CONTROL_PREFIX + '/server-tools?session=' + encodeURIComponent(sessionId),
              { method: 'GET', mode: 'cors', cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal },
            );
            const payload = await readJsonSafe(response);
            if (!response.ok) return;
            const next = normalizeToolsState(payload);
            if (next !== null && aliveRef.current) setToolsState(next);
          } catch (error) {
            /* No answer leaves the Tools cell absent: the chip still draws. */
          }
        })();
        return () => {
          try {
            controller.abort();
          } catch (error) {
            /* already aborted */
          }
        };
      }, [feedState.origin, sessionId, isRouterPlus]);

      /*
       * Read this model's upstream endpoints, once per page: the list belongs to the model,
       * not to the Session, and the chip remounts on every provider switch. A refusal — a
       * Host that predates the route answers 404, the route itself answers 502 — is the
       * empty list, and it is the one thing not cached, so a Host that gains the route (or
       * an upstream that came back) is picked up by the next mount instead of never.
       */
      React.useEffect(() => {
        const origin = feedState.origin;
        const base = baseModelId(modelKey);
        if (isRouterPlus) return undefined;
        /* Which model the rows in state belong to, so the pane's own read can tell whether
           the answer it is holding is still for the model on screen. */
        providerModelRef.current = base;
        if (origin === null || base === '') {
          applyProviderList(EMPTY_PROVIDER_LIST);
          return undefined;
        }
        /* Keyed by origin as well as model: a rebind puts the page in front of a different
           Host, and that Host's list for the same model is not this list. */
        const cacheKey = origin + '|' + base;
        const cached = cachedProviderList(cacheKey);
        if (cached !== null) {
          applyProviderList(cached);
          return undefined;
        }
        applyProviderList(EMPTY_PROVIDER_LIST);
        const controller = new AbortController();
        const seq = providerSeqRef.current + 1;
        providerSeqRef.current = seq;
        void (async () => {
          const answer = await readProviderList(origin, base, controller.signal);
          /* A read that started earlier may land later: the pane's own read is newer, so its
             answer stands and this one is dropped rather than painted over it. */
          if (providerAppliedRef.current > seq) return;
          const next = nextProviderList(EMPTY_PROVIDER_LIST, answer);
          if (next === null) return;
          providerAppliedRef.current = seq;
          rememberProviderList(cacheKey, next);
          applyProviderList(next);
        })();
        return () => {
          try {
            controller.abort();
          } catch (error) {
            /* already aborted */
          }
        };
      }, [feedState.origin, modelKey, isRouterPlus]);

      /*
       * Which facts an endpoint row states, read once per origin.
       *
       * Deliberately its own request rather than a field of `/providers`: that body is cached
       * for ten minutes (see `providerListCache`), so a preference carried inside it would
       * freeze at whatever the first model read — and a Settings change would not reach an
       * already-open composer.
       */
      React.useEffect(() => {
        const origin = feedState.origin;
        if (origin === null) return undefined;
        const controller = new AbortController();
        void (async () => {
          try {
            const response = await fetch(origin + CONTROL_PREFIX + '/provider-facts', {
              method: 'GET',
              mode: 'cors',
              cache: 'no-store',
              headers: { accept: 'application/json' },
              signal: controller.signal,
            });
            const payload = await readJsonSafe(response);
            if (!response.ok) return;
            const next = normalizeProviderFactsPayload(payload);
            if (next !== null && aliveRef.current) setProviderFacts(next);
          } catch (error) {
            /* No answer leaves the row exactly as it shipped: every fact on. */
          }
        })();
        return () => {
          try {
            controller.abort();
          } catch (error) {
            /* already aborted */
          }
        };
        /* Re-read on every pane: a Settings change is made in another surface, and a chip
           that only read once per origin would show the old vocabulary until it remounted. */
      }, [feedState.origin, pane]);

      /* Anchor the popover above the trigger, in viewport coordinates: the composer bar
         clips vertical overflow, so an absolutely positioned menu would be cut off. */
      React.useEffect(() => {
        if (!open) return undefined;
        const node = chipRef.current;
        if (node !== null && node !== undefined && typeof node.getBoundingClientRect === 'function') {
          const rect = node.getBoundingClientRect();
          const height = typeof window === 'undefined' ? 0 : Number(window.innerHeight) || 0;
          setAnchor({
            left: Math.max(8, Math.round(rect.left)),
            bottom: Math.max(8, Math.round(height - rect.top + 6)),
          });
        }
        return undefined;
      }, [open]);

      /* Close on an outside press or Escape, like the composer's own model menu. */
      React.useEffect(() => {
        if (!open) return undefined;
        if (typeof document === 'undefined') return undefined;
        const onPress = (event) => {
          if (chipRef.current !== null && chipRef.current.contains(event.target)) return;
          if (menuRef.current !== null && menuRef.current.contains(event.target)) return;
          setOpen(false);
        };
        const onKey = (event) => {
          if (event.key === 'Escape') {
            setOpen(false);
            setError('');
          }
        };
        document.addEventListener('mousedown', onPress);
        document.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onPress);
          document.removeEventListener('keydown', onKey);
        };
      }, [open]);

      /* Focus follows the pane, like the model picker: a drill puts the keyboard on the
         ticked row (or the first one), and coming back hands it to the cell that opened the
         pane. The ref is consumed on the next render, once the new pane is in the DOM. */
      React.useEffect(() => {
        if (!open) return undefined;
        const intent = pendingFocusRef.current;
        pendingFocusRef.current = null;
        if (intent === null) return undefined;
        if (intent !== 'row') {
          const ref = cellRefs[intent] === undefined ? tierCellRef : cellRefs[intent];
          const cell = ref.current;
          if (cell !== null && cell !== undefined && typeof cell.focus === 'function') {
            try {
              cell.focus({ preventScroll: true });
            } catch (error) {
              /* an engine that only takes the argument-less form */
            }
          }
          return undefined;
        }
        const menu = menuRef.current;
        if (menu === null || menu === undefined || typeof menu.querySelector !== 'function') return undefined;
        const ticked = menu.querySelector('[role="option"][aria-selected="true"]:not([disabled])');
        const first = menu.querySelector('[role="option"]:not([disabled])');
        const node = ticked !== null ? ticked : first;
        if (node !== null && typeof node.focus === 'function') {
          try {
            node.focus({ preventScroll: true });
          } catch (error) {
            /* an engine that only takes the argument-less form */
          }
        }
        return undefined;
      }, [open, pane]);

      /* What this Session currently runs on. Nothing renders unless the feed is loaded,
         the Session has a selection, that selection's provider row exists, and the row is
         mounted from one of our targets (see `normalizeTargets`). */
      const data = feedState.data;
      if (data === null || providerKey === '' || modelKey === '' || typeof sessionId !== 'string' || sessionId === '') return null;

      const source = providerSourceOf(data, providerKey);
      if (source === null) return null;

      /* A plain upstream link (or a legacy `<origin>/<tier>/v1` leg) mounts nothing of
         ours, so the relay would ignore a tier for it: no chip. */
      if (stringValue(source.targetId).trim() === '') return null;

      const name = stringValue(source.displayName).trim() || providerKey;
      /* One mutation at a time, whichever facet started it: all three write the same Session. */
      const busy = pendingTier !== null || pendingPrecision !== null || pendingProvider !== null || pendingTools !== undefined;
      /* `chosen` is the preset this Session picked, empty while it follows the profile
         default; `preset` is what its next request will actually send. */
      const activePreset = isRouterPlus ? (rpState === null ? 'auto' : rpState.preset) : tierState === null ? 'none' : tierState.preset;
      const chosenPreset = isRouterPlus ? (rpState === null ? '' : rpState.chosenPreset) : tierState === null || tierState.chosen === null ? '' : tierState.chosen;
      const profileDefault = isRouterPlus ? (rpState === null ? 'auto' : rpState.default.preset) : tierState === null ? 'none' : tierState.default;
      /* The floor the chip badges. A pending pick reads optimistically (`pendingPrecision`),
         so the badge and the ticked row move on the press; the read-back then replaces it,
         or reverts to the confirmed floor when the POST fails. */
      const precisionChoice = precisionState === null ? DEFAULT_PRECISION_CHOICE : precisionState;
      /* `''` is a pending hand-back to the profile default: the chip then paints that floor,
         not the one the Session is leaving, and the read-back settles either way. */
      const shownInherited = pendingPrecision === null
        ? precisionChoice.inherited === true
        : pendingPrecision === '';
      const shownFloor = pendingPrecision === null
        ? precisionChoice.floor
        : pendingPrecision === ''
          ? precisionChoice.default.floor
          : pendingPrecision;
      const shownUnknown = pendingPrecision === null
        ? precisionChoice.includeUnknown
        : pendingPrecision === ''
          ? precisionChoice.default.includeUnknown
          : precisionIncludeUnknownDefault(pendingPrecision);
      /* The pin the chip displays, read the same optimistic way: a pending write stands in
         for the confirmed one until the read-back settles it, and `''` is a pending clear.
         A pin owns the tier and the floor, so these two lines decide all three cells. */
      const confirmedPin = isRouterPlus ? (rpState === null ? null : rpState.pin) : providerPinForModel(providerState, modelKey);
      const pinnedProvider = pendingProvider === null
        ? confirmedPin
        : pendingProvider === ''
          ? null
          : providerPinFromList(providerList, pendingProvider);
      const pinnedTag = pinnedProvider === null ? '' : pinnedProvider.tag;
      /* The server tools the chip displays, read optimistically like the other facets:
         `pendingTools === undefined` is idle, `null` is a pending hand-back to the
         profile default, and an array is a pending set. */
      const shownTools = toolsState === null
        ? null
        : pendingTools === undefined
          ? toolsState
          : pendingTools === null
            ? { ...toolsState, chosen: null, effective: toolsState.default, inherited: true }
            : { ...toolsState, chosen: pendingTools, effective: pendingTools, inherited: false };
      /* Labels only. What each preset actually sends is explained once on the settings
         page; repeating it here would make every open menu a wall of text. */
      const presetLabel = (id) => t((isRouterPlus ? 'routerplus.preset.' : 'preset.') + id);
      /* `<preset label>` + `<precision short label>`, or the preset label alone while the floor is
         `any` — which is what keeps a chip nobody has configured pixel-identical to the one this
         plugin already shipped. The two halves stay apart so the floor can be painted in the
         caption tone, the way the model seat paints its effort. A pinned endpoint replaces
         both halves with the endpoint it fixes. */
      const orPreset = isRouterPlus ? '' : openRouterPresetSlug(modelKey);
      const badgeParts = isRouterPlus ? routerPlusBadgeParts(t, presetLabel(activePreset), pinnedProvider) : orPreset !== ''
        ? chipBadgeParts(t, presetLabel(activePreset), { floor: shownFloor }, null, orPreset)
        : pinnedProvider !== null
        ? chipBadgeParts(t, presetLabel(activePreset), { floor: shownFloor }, pinnedProvider)
        : pendingTier === null
          ? chipBadgeParts(t, presetLabel(activePreset), { floor: shownFloor })
          : { label: t('tier.switching'), precision: '' };
      const badge = badgeParts.precision === ''
        ? badgeParts.label
        : badgeParts.label + ' ' + badgeParts.precision;
      const tierText = badge;
      /* The root cells always exist; the rows only matter once a cell has been pressed. */
      const cells = isRouterPlus ? routerPlusRootCells(t, { presetLabel, activePreset, pin: pinnedProvider, tools: shownTools }) : chipRootCells(t, {
        presetLabel: presetLabel,
        activePreset: activePreset,
        switchingPreset: pendingTier !== null,
        floor: shownFloor,
        provider: pinnedProvider,
        orPreset: orPreset,
        tools: shownTools,
      });
      const rows = pane === CHIP_PANE_ROOT
         ? []
         : isRouterPlus && pane === 'routing' ? routerPlusRoutingRows(t, { defaultPreset: profileDefault, chosenPreset, presets: rpState === null ? [] : rpState.presets })
         : isRouterPlus && pane === 'provider' ? providerFacetRows(t, { providerKind: routeProvider, providerList, providerFacts, pinnedTag, query: providerQuery })
         : chipFacetRows(t, pane, {
            presetLabel: presetLabel,
            profileDefault: profileDefault,
            chosenPreset: chosenPreset,
            /* The pane ticks the inherit row when the Session has chosen nothing, and the
               floor row only when that floor is the Session's own choice. */
            chosenPrecision: shownInherited ? '' : shownFloor,
            profileDefaultFloor: precisionChoice.default.floor,
            precisionFloors: precisionChoice.floors,
            providerList: providerList,
            providerFacts: providerFacts,
            pinnedTag: pinnedTag,
            query: providerQuery,
            catalog: shownTools === null ? [] : shownTools.catalog,
            default: shownTools === null ? [] : shownTools.default,
            effective: shownTools === null ? [] : shownTools.effective,
            inherited: shownTools === null ? true : shownTools.inherited,
            api: source.api,
          });

      /* One POST, no provider write: the Host records the choice for this Session and the
         relay applies it to the request body on the way out. Both facets share this
         transport, so a timeout or a cut response is handled in exactly one place. */
      const postControl = async (path, body) => {
        const origin = feedState.origin;
        if (origin === null) throw new Error(t('offline.noReason'));
        const controller = new AbortController();
        actionRef.current = controller;
        const timer = setTimeout(() => {
          try {
            controller.abort();
          } catch (error) {
            /* already settled */
          }
        }, MUTATION_TIMEOUT_MS);
        try {
          const response = await fetch(origin + CONTROL_PREFIX + path, {
            method: 'POST',
            mode: 'cors',
            cache: 'no-store',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              'x-oorp-client': CLIENT_HEADER,
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          const payload = await readJsonSafe(response);
          if (!response.ok) {
            throw new Error(
              controlErrorMessage(payload, t('error.http', { status: String(response.status) })),
            );
          }
          return payload;
        } finally {
          clearTimeout(timer);
          if (actionRef.current === controller) actionRef.current = null;
        }
      };

      const postTier = async (preset) => {
        const payload = await postControl('/tier', {
          session: sessionId,
          preset: preset === '' ? null : preset,
        });
        const next = normalizePresetState(payload);
        if (next === null) throw new Error(t('strip.stalled'));
        return next;
      };

      const changeRouterPlus = async (patch) => {
        if (busy) return;
        setPendingTier('routerplus');
        setError('');
        try {
          const payload = await postControl('/routerplus/routing', routerPlusRoutingBody(sessionId, modelKey, patch));
          const next = normalizeRouterPlusRoutingState(payload);
          if (next === null) throw new Error(t('strip.stalled'));
          if (aliveRef.current) {
            setRpState(next);
            setPromptPrice(next.maxPrice && next.maxPrice.prompt !== undefined ? String(next.maxPrice.prompt) : '');
            setCompletionPrice(next.maxPrice && next.maxPrice.completion !== undefined ? String(next.maxPrice.completion) : '');
          }
        } catch (exception) {
          if (aliveRef.current) setError(unknownOutcomeMessage(t, exception));
        } finally {
          if (aliveRef.current) setPendingTier(null);
        }
      };

      /* The body names both halves of the floor; the wire list is materialised by the relay
         on read, so the client never sends `allow` and never derives it itself. */
      const postPrecision = async (floor) => {
        /* `''` is the clear: the Host forgets this Session's floor and it inherits again.
           `null` is the documented "hand back" body, not a missing field. */
        const body = floor === '' ? precisionClearBody(sessionId) : precisionPostBody(sessionId, floor);
        const payload = await postControl('/precision', body);
        const next = normalizePrecisionState(payload);
        if (next === null) throw new Error(t('strip.stalled'));
        return next;
      };

      /* The pin is the endpoint tag itself: the Host records it for this Session and the
         relay turns it into the request's provider preference, so nothing here writes a
         provider row. The model travels with it so the Host can resolve a tag it has never
         listed for that id; the base id is the one the pin belongs to, not the variant. */
      const postProvider = async (tag) => {
        const payload = await postControl('/provider', {
          session: sessionId,
          provider: tag === '' ? null : tag,
          model: baseModelId(modelKey),
        });
        const next = normalizeProviderState(payload);
        if (next === null) throw new Error(t('strip.stalled'));
        return next;
      };

      const switchTier = async (preset) => {
        if (busy) return;
        if (preset === chosenPreset) {
          setError('');
          return;
        }
        setPendingTier(preset);
        setError('');

        let next = null;
        let failure = '';
        try {
          next = await postTier(preset);
        } catch (exception) {
          failure = unknownOutcomeMessage(t, exception);
        }

        if (!aliveRef.current) return;
        setPendingTier(null);
        if (next === null) {
          setError(t('tier.error', { message: failure === '' ? t('offline.noReason') : failure }));
          return;
        }
        setTierState(next);
        /* The popover stays open: the root cells are one press away, and a pick that closed
           it made "Cheapest · ≥8-bit" a two-visit round trip. */
      };

      const switchPrecision = async (floor) => {
        if (busy) return;
        const inherit = floor === '';
        const target = inherit ? '' : precisionFloorOf(floor);
        const alreadyInherited = precisionChoice.inherited === true;
        if (inherit ? alreadyInherited : !alreadyInherited && target === precisionChoice.floor) {
          setError('');
          return;
        }
        setPendingPrecision(target);
        setError('');

        let next = null;
        let failure = '';
        try {
          next = await postPrecision(target);
        } catch (exception) {
          failure = unknownOutcomeMessage(t, exception);
        }

        if (!aliveRef.current) return;
        setPendingPrecision(null);
        if (next === null) {
          setError(
            t('precision.error', { message: failure === '' ? t('offline.noReason') : failure }),
          );
          return;
        }
        setPrecisionState(next);
      };

      const switchProvider = async (tag) => {
        if (busy) return;
        const target = stringValue(tag).trim();
        /* Re-picking the row that is already ticked is not a write: it is a no-op that must
           not cost a round trip, exactly like re-picking the current preset. */
        if (target === pinnedTag) {
          setError('');
          return;
        }
        /* `''` is the clear: `pendingProvider === null` is the only idle state, which is
           what lets the pending value stay a plain string the cells can render. */
        setPendingProvider(target);
        setError('');

        let next = null;
        let failure = '';
        try {
          next = await postProvider(target);
        } catch (exception) {
          failure = unknownOutcomeMessage(t, exception);
        }

        if (!aliveRef.current) return;
        setPendingProvider(null);
        if (next === null) {
          setError(
            t('provider.error', { message: failure === '' ? t('offline.noReason') : failure }),
          );
          return;
        }
        setProviderState(next);
        /* Like the other two: the popover stays open on the root cells, so pinning one
           endpoint and unpinning it is not a two-visit round trip. */
      };

      /* The server tools are a set, not a single pick: the Host records the whole set for
         this Session and the relay merges it into the request's `tools` array. `null` hands
         the Session back to the profile default; `[]` is an explicit "none". */
      const postTools = async (tools) => {
        const payload = await postControl('/server-tools', toolsPostBody(sessionId, tools, isRouterPlus ? routeProvider : undefined));
        const next = normalizeToolsState(payload, isRouterPlus ? routeProvider : undefined);
        if (next === null) throw new Error(t('strip.stalled'));
        return next;
      };

      const switchTools = async (value) => {
        if (busy) return;
        const current = shownTools === null ? { effective: [], inherited: true } : shownTools;
        let pending;
        if (value === '') {
          if (current.inherited === true) {
            setError('');
            return;
          }
          pending = null;
        } else if (value === '__none__') {
          if (current.inherited !== true && current.effective.length === 0) {
            setError('');
            return;
          }
          pending = [];
        } else {
          const id = stringValue(value).trim();
          if (!isServerToolId(id, routeProvider)) return;
          pending = current.effective.includes(id)
            ? current.effective.filter((entry) => entry !== id)
            : current.effective.concat(id);
        }
        setPendingTools(pending);
        setError('');
        let next = null;
        let failure = '';
        try {
          next = await postTools(pending);
        } catch (exception) {
          failure = unknownOutcomeMessage(t, exception);
        }
        if (!aliveRef.current) return;
        setPendingTools(undefined);
        if (next === null) {
          setError(t('tools.error', { message: failure === '' ? t('offline.noReason') : failure }));
          return;
        }
        setToolsState(next);
      };

      /* The focusable items of the pane that is showing: the root cells that are not owned
         by a pin, or the rows. Headings are `role="presentation"`, so they never appear. */
      const paneItems = () => {
        const menu = menuRef.current;
        if (menu === null || menu === undefined || typeof menu.querySelectorAll !== 'function') return [];
        const selector = pane === CHIP_PANE_ROOT
          ? '[role="menuitem"]:not([disabled])'
          : '[role="option"]:not([disabled])';
        return Array.prototype.slice.call(menu.querySelectorAll(selector));
      };

      /* ↑/↓ walk the cells on the root pane and the rows inside a list, as they do in the
         model picker; nothing else here moves focus. */
      const moveFocus = (offset) => {
        const items = paneItems();
        if (items.length === 0) return;
        const focusedIndex = items.indexOf(
          typeof document === 'undefined' ? null : document.activeElement,
        );
        const at = focusedIndex === -1
          ? offset > 0
            ? 0
            : items.length - 1
          : (focusedIndex + offset + items.length) % items.length;
        const node = items[at];
        if (node !== null && node !== undefined && typeof node.focus === 'function') node.focus();
      };

      /*
       * Re-read this model's endpoints each time the provider pane opens.
       *
       * The mount read lands before the relay has ever spent a request's key on this model's
       * listing, so a page that has just loaded is painted with the keyless answer — price and
       * uptime, no speed — and the numbers only exist once a request has gone through the relay
       * for that model. Nothing re-runs the mount effect afterwards (its inputs do not change),
       * so without this read the first answer would stand for the life of the page and read as
       * the speed facts being broken. The rows already on screen stay until the answer lands,
       * and a refusal leaves them alone.
       */
      const refreshProviderPane = () => {
        if (isRouterPlus) return;
        const origin = feedState.origin;
        const base = baseModelId(modelKey);
        if (origin === null || base === '') return;
        if (providerRefreshRef.current !== null) return;
        const cacheKey = origin + '|' + base;
        const controller = new AbortController();
        providerRefreshRef.current = controller;
        const seq = providerSeqRef.current + 1;
        providerSeqRef.current = seq;
        void (async () => {
          try {
            const answer = await readProviderList(origin, base, controller.signal);
            /* The composer moved on while this read was open: its rows belong to a model that
               is no longer on screen, so they are dropped rather than painted over the new one. */
            if (providerModelRef.current !== base) return;
            if (providerAppliedRef.current > seq) return;
            /* An empty answer over rows we already hold is a failed read wearing an empty
               listing's clothes (see `nextProviderList`), so it keeps them. */
            const next = nextProviderList(providerListRef.current, answer);
            if (next === null) return;
            providerAppliedRef.current = seq;
            rememberProviderList(cacheKey, next);
            applyProviderList(next);
          } finally {
            if (providerRefreshRef.current === controller) providerRefreshRef.current = null;
          }
        })();
      };

      /* Re-read the catalog and this Session's choice when the Tools pane opens: the
         catalog is cached by the Host, and a Settings change can land while the composer
         stays mounted. */
      const refreshToolsPane = () => {
        const origin = feedState.origin;
        if (origin === null || typeof sessionId !== 'string' || sessionId === '') return;
        if (toolsRefreshRef.current !== null) return;
        const controller = new AbortController();
        toolsRefreshRef.current = controller;
        void (async () => {
          try {
            const response = await fetch(
              origin + CONTROL_PREFIX + '/server-tools' + toolsQuery(sessionId, isRouterPlus ? routeProvider : undefined),
              { method: 'GET', mode: 'cors', cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal },
            );
            const payload = await readJsonSafe(response);
            if (!response.ok) return;
            const next = normalizeToolsState(payload, isRouterPlus ? routeProvider : undefined);
            if (next !== null && aliveRef.current) setToolsState(next);
          } catch (error) {
            /* keep the rows already on screen */
          } finally {
            if (toolsRefreshRef.current === controller) toolsRefreshRef.current = null;
          }
        })();
      };

      /** Drill into one list: the next render puts the keyboard on its ticked row. */
      const drill = (next) => {
        /* A cell a pin owns states the endpoint's value and has no list behind it: the
           render disables the button, and the decision is refused here too so no other
           route into a pane (a stale focus intent, a future control) can reach one. */
        const cell = cells.find((candidate) => candidate.facet === next);
        if (cell !== undefined && cell.disabled === true) return;
        pendingFocusRef.current = 'row';
        /* A stale failure belongs to the pane it happened in, not to this one. */
        setError('');
        setPane(next);
        /* The endpoint rows are the only pane whose facts change without this page doing
           anything: opening it re-reads them, which is what puts speed facts in a menu left
           open since before the model was first used. */
        if (next === 'provider') refreshProviderPane();
        /* The catalog is cached by the Host, and a Settings change can land while the
           composer stays mounted: opening the pane re-reads both the catalog and this
           Session's choice. */
        if (next === 'tools') refreshToolsPane();
      };

      /** Leave a drilled pane for the root cells, handing the keyboard back to its cell. */
      const back = () => {
        const from = pane === CHIP_PANE_ROOT ? 'tier' : pane;
        pendingFocusRef.current = from;
        setPane(CHIP_PANE_ROOT);
      };

      const closeMenu = (restoreFocus) => {
        setOpen(false);
        setPane(CHIP_PANE_ROOT);
        pendingFocusRef.current = null;
        /* A search belongs to the visit that typed it: reopening the menu lists everything,
           so a filtered list is never mistaken for the endpoints a model actually has. */
        setProviderQuery('');
        setError('');
        setPendingTools(undefined);
        if (restoreFocus !== true) return;
        queueMicrotask(() => {
          const node = chipRef.current;
          if (node !== null && node !== undefined && typeof node.focus === 'function') {
            try {
              node.focus({ preventScroll: true });
            } catch (error) {
              /* an engine that only takes the argument-less form */
            }
          }
        });
      };

      /* Escape and Shift+Tab leave a drilled pane first and only close from the root, which
         is the ladder the model picker uses. The handler sits on the chip wrapper so it sees
         keys from the trigger and from the popover alike. */
      const onChipKeyDown = (event) => {
        if (!open) return;
        /* A typed search is the innermost thing Escape can undo: one press empties the box and
           keeps the pane, the next walks back to the cells as it always did. */
        if (event.key === 'Escape' && pane === 'provider' && providerQuery !== '') {
          event.preventDefault();
          event.stopPropagation();
          setProviderQuery('');
          return;
        }
        if (event.key === 'Escape' || (event.key === 'Tab' && event.shiftKey === true)) {
          event.preventDefault();
          event.stopPropagation();
          if (chipPaneAfterKey(pane, event.key, event.shiftKey === true) === null) closeMenu(true);
          else back();
          return;
        }
        if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !(isRouterPlus && event.target && event.target.tagName === 'INPUT')) {
          event.preventDefault();
          moveFocus(event.key === 'ArrowDown' ? 1 : -1);
        }
      };

      /* A pick always returns to the root cells, and the popover stays open: that is the
         one deliberate difference from the model picker, which closes on selection. */
      const chooseRow = (row) => {
        const from = pane;
        /* The Tools pane is multi-select: a toggle keeps the pane open so several tools
           can be set in one visit, and the row's own tick is the feedback. */
        if (pane === 'tools') {
          void switchTools(row.value);
          return;
        }
        if (isRouterPlus) {
          if (pane === 'provider') void changeRouterPlus({ pin: row.value || null });
          else if (pane === 'routing') void changeRouterPlus({ preset: row.value || null });
          pendingFocusRef.current = from;
          setPane(CHIP_PANE_ROOT);
          return;
        }
        if (pane === 'precision') void switchPrecision(row.value);
        else if (pane === 'provider') void switchProvider(row.value);
        else void switchTier(row.value);
        pendingFocusRef.current = from === CHIP_PANE_ROOT ? 'tier' : from;
        setPane(CHIP_PANE_ROOT);
        setError('');
      };

      const openMenu = () => {
        if (busy) return;
        if (open) {
          closeMenu(false);
          return;
        }
        setError('');
        pendingFocusRef.current = null;
        setPane(CHIP_PANE_ROOT);
        /* Every visit starts unfiltered. Resetting on the way *in* rather than only on the way
           out is what makes that true for the outside-press and document-key closes too, which
           never pass through `closeMenu`. */
        setProviderQuery('');
        setPendingTools(undefined);
        setOpen(true);
      };

      const menuStyle = Object.assign(
        {
          position: 'fixed',
          zIndex: 1100,
          display: 'flex',
          flexDirection: 'column',
          gap: '2px',
          minWidth: 'min(220px, 100vw - 24px)',
          maxHeight: 'min(320px, 100vh - 96px)',
          overflowY: 'auto',
          padding: '4px',
          border: '1px solid ' + COLORS.border,
          borderRadius: 'var(--dsw-radius-md, 8px)',
          background: COLORS.layerTwo,
          boxShadow: 'var(--dsw-elevation-prominent, 0 8px 24px rgba(0, 0, 0, 0.18))',
        },
        anchor === null
          ? { left: '8px', bottom: '96px' }
          : { left: String(anchor.left) + 'px', bottom: String(anchor.bottom) + 'px' },
      );

      const errorLine =
        error === '' ? null : h('p', { role: 'alert', style: Object.assign({}, ALERT_STYLE, { margin: '4px 4px 0' }) }, error);

      /* One option kind per pane, so each row is pinned by an attribute of its own facet.
         The endpoint pane is the only one whose list also carries heading rows. */
      const rowKind = pane === 'precision' ? 'precision' : pane === 'provider' ? 'provider' : pane === 'tools' ? 'tools' : 'preset';
      const activeRows = rows.map((row) =>
        row.header === true
          ? /* A heading is a label, not an option: no role and no tab stop, so the arrow
               keys walk the endpoints underneath it and never land on a word. */
            h('div', { key: row.key, role: 'presentation', style: CHIP_GROUP_STYLE }, row.label)
          : h(ChipOption, {
              key: row.key,
              value: row.value,
              label: row.label,
              hint: row.hint,
              kind: rowKind,
              unavailable: row.unavailable === true,
              selected: row.selected,
              disabled: busy || row.disabled === true,
              onClick: () => {
                chooseRow(row);
              },
            }),
      );

      /* The root pane: one cell per facet, saying what the Session runs on and opening
         the list behind each. The values are the same ones the trigger badges; a cell the
         pin or an OpenRouter preset owns is disabled, so it states the value without
         offering the choice back. The Tools cell is present only when the Host answered
         `/server-tools`, so an older Host keeps the three-cell menu it shipped with. */
      const rootPane = h(
        'div',
        { role: 'menu', 'aria-label': t('chip.menuAria'), style: CHIP_PANE_STYLE },
        cells.map((cell) =>
          h(ChipCell, {
            key: cell.facet,
            cellRef: cellRefs[cell.facet],
            label: cell.label,
            value: cell.value,
            ariaLabel: cell.ariaLabel,
            disabled: cell.disabled,
            onClick: () => {
              drill(cell.facet);
            },
          }),
        ),
      );

      /* The drilled pane: the listbox the pressed cell names, with the hint that belongs to
         it. The endpoint pane's hint is the one that also warns about a missing list or a
         pin that has outlived it, because there is nowhere else to say either. */
      const drilledPane = h(
        'div',
        { style: CHIP_PANE_STYLE },
        /* The search box sits above the list it filters — and above the row that clears a pin,
           so it stays one keystroke away from a pane holding forty-five endpoints. */
        pane === 'provider'
          ? h('input', {
              key: 'provider-search',
              type: 'search',
              value: providerQuery,
              placeholder: t('provider.search.placeholder'),
              'aria-label': t('provider.search'),
              autoComplete: 'off',
              spellCheck: false,
              'data-provider-search': 'true',
              onChange: (event) => setProviderQuery(event.target.value),
              onFocus: () => setSearchFocused(true),
              onBlur: () => setSearchFocused(false),
              style: searchFocused
                ? Object.assign({}, CHIP_SEARCH_STYLE, CHIP_SEARCH_FOCUS_STYLE)
                : CHIP_SEARCH_STYLE,
            })
          : null,
         h(
           'div',
           {
             role: 'listbox',
            'aria-multiselectable': pane === 'tools' ? 'true' : undefined,
            'aria-label':
              pane === 'provider'
                ? t('provider.listAria', { name: name })
                : pane === 'precision'
                  ? t('precision.listAria', { name: name })
                  : pane === 'tools'
                    ? t('tools.listAria', { name: name })
                    : t('strip.tierAria', { name: name }),
            style: CHIP_LIST_STYLE,
          },
           activeRows,
         ),
         isRouterPlus && pane === 'routing' ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '6px' } },
           h('label', null, t('routerplus.price.prompt'), h('input', { type: 'number', min: 0, step: 'any', value: promptPrice, disabled: busy, onChange: (event) => setPromptPrice(event.target.value) })),
           h('label', null, t('routerplus.price.completion'), h('input', { type: 'number', min: 0, step: 'any', value: completionPrice, disabled: busy, onChange: (event) => setCompletionPrice(event.target.value) })),
           h(ActionButton, { label: t('routerplus.price.apply'), disabled: busy, onClick: () => {
             const parsed = parseMaxPriceInputs(promptPrice, completionPrice);
             if (!parsed.ok) setError(t('routerplus.price.invalid'));
             else void changeRouterPlus({ maxPrice: parsed.maxPrice });
           } }),
           h(ActionButton, { label: t('routerplus.price.clear'), disabled: busy, onClick: () => { void changeRouterPlus({ maxPrice: null }); } }),
         ) : null,
         pane === 'provider'
           ? h('p', { style: CHIP_HINT_STYLE }, isRouterPlus ? providerPaneHint(t, providerList, pinnedTag, providerQuery, routeProvider) : providerPaneHint(t, providerList, pinnedTag, providerQuery))
          : pane === 'precision'
            ? shownUnknown
              ? h('p', { style: CHIP_HINT_STYLE }, t('precision.unknownAdmitted'))
              : null
            : pane === 'tools'
              ? h('p', { style: CHIP_HINT_STYLE }, t(isRouterPlus ? 'routerplus.tools.hint' : 'tools.hint'))
              : h('p', { style: CHIP_HINT_STYLE }, t('preset.hint')),
      );

      /* Errors sit below whichever pane is showing, so a failed pick is still readable after
         it has returned to the root cells. */
      const popover = open
        ? h(
            'div',
            {
              ref: menuRef,
              style: menuStyle,
              'aria-busy': busy ? 'true' : undefined,
            },
            pane === CHIP_PANE_ROOT ? rootPane : drilledPane,
            pane === CHIP_PANE_ROOT && orPreset !== ''
              ? h('p', { style: CHIP_HINT_STYLE }, t('chip.orPreset.hint', { slug: orPreset }))
              : null,
            errorLine,
          )
        : null;

      return h(
        'div',
        {
          style: { position: 'relative', display: 'inline-flex', minWidth: 0 },
          onKeyDown: onChipKeyDown,
        },
        h(
          'button',
          {
            type: 'button',
            ref: chipRef,
            'aria-haspopup': 'menu',
            'aria-expanded': open,
            'aria-busy': busy ? 'true' : undefined,
            'aria-label': t('tier.aria', { name: name, tier: tierText }),
            title: t('strip.tierAria', { name: name }),
            disabled: busy,
            onMouseDown: (event) => event.preventDefault(),
            onMouseEnter: () => setHovered(true),
            onMouseLeave: () => setHovered(false),
            onFocus: () => setFocused(true),
            onBlur: () => setFocused(false),
            onClick: openMenu,
            style: chipStyle({ open: open, hovered: hovered, focused: focused, disabled: busy }),
          },
          h('span', { style: CHIP_TEXT_STYLE }, badgeParts.label),
          badgeParts.precision === ''
            ? null
            : h('span', { style: CHIP_PRECISION_STYLE }, badgeParts.precision),
          h('span', { 'aria-hidden': 'true', style: CHIP_CARET_STYLE }, open ? '\u25b4' : '\u25be'),
        ),
        popover,
      );
    }

    /* ----------------------------------------- sidebar spend card and its dialog */

    /**
     * Hard stop for the card: a thrown render must leave the sidebar's foot intact. Unlike
     * the page boundary it renders nothing *and* logs nothing — the sidebar is always on
     * screen, and a footer card is not the place to announce that it failed.
     */
    class UsageBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { failed: false };
      }

      static getDerivedStateFromError() {
        return { failed: true };
      }

      render() {
        return this.state.failed === true ? null : this.props.children;
      }
    }

    /* -------------------------- session cost feed and cost readouts */

    /**
     * Shared poll of `/session-usage` per Session. The header chip and every response
     * cost line in that Session subscribe to one feed, so opening a long conversation
     * still sends one request per interval instead of one per message.
     */
    /** @type {Map<string, any>} */
    const sessionCostFeeds = new Map();

    function createSessionCostFeed(sessionId) {
      let snapshot = null;
      let timer = null;
      let inflight = null;
      let stopped = true;
      const listeners = new Set();

      const notify = () => {
        for (const listener of listeners) {
          try {
            listener(snapshot);
          } catch (error) {
            /* one listener must not break the remaining subscribers */
          }
        }
      };

      const schedule = (delayMs) => {
        if (stopped) return;
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          void tick();
        }, delayMs);
      };

      const load = async () => {
        const controller = new AbortController();
        inflight = controller;
        const timeout = setTimeout(() => {
          try {
            controller.abort();
          } catch (error) {
            /* already settled */
          }
        }, STATUS_TIMEOUT_MS);
        try {
          const response = await fetch(
            controlUrl('/session-usage?session=' + encodeURIComponent(sessionId)),
            {
              method: 'GET',
              mode: 'cors',
              cache: 'no-store',
              headers: { accept: 'application/json' },
              signal: controller.signal,
            },
          );
          if (!response.ok) return null;
          let payload = null;
          try {
            payload = await response.json();
          } catch (error) {
            payload = null;
          }
          return normalizeSessionUsage(payload);
        } finally {
          clearTimeout(timeout);
          if (inflight === controller) inflight = null;
        }
      };

      async function tick() {
        if (stopped) return;
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (!hidden) {
          let next = null;
          try {
            next = await load();
          } catch (error) {
            /* A refusal, timeout or reloading Host keeps the last good snapshot. */
            next = null;
          }
          if (stopped) return;
          if (next !== null) {
            snapshot = next;
            notify();
          }
        }
        schedule(SESSION_COST_POLL_INTERVAL_MS);
      }

      const feed = {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener);
          if (listeners.size === 1) {
            stopped = false;
            schedule(0);
          }
          return () => {
            listeners.delete(listener);
            if (listeners.size > 0) return;
            stopped = true;
            if (timer !== null) {
              clearTimeout(timer);
              timer = null;
            }
            if (inflight !== null) {
              try {
                inflight.abort();
              } catch (error) {
                /* already settled */
              }
              inflight = null;
            }
            if (sessionCostFeeds.get(sessionId) === feed) sessionCostFeeds.delete(sessionId);
          };
        },
      };
      return feed;
    }

    function getSessionCostFeed(sessionId) {
      let feed = sessionCostFeeds.get(sessionId);
      if (feed === undefined) {
        feed = createSessionCostFeed(sessionId);
        sessionCostFeeds.set(sessionId, feed);
      }
      return feed;
    }

    function useSessionCost(sessionId) {
      const id = stringValue(sessionId).trim();
      const feed = id === '' ? null : getSessionCostFeed(id);
      const [snapshot, setSnapshot] = React.useState(() => (feed === null ? null : feed.getSnapshot()));
      React.useEffect(() => {
        if (feed === null) {
          setSnapshot(null);
          return undefined;
        }
        setSnapshot(feed.getSnapshot());
        return feed.subscribe(setSnapshot);
      }, [feed]);
      return feed === null ? null : snapshot;
    }

    /** Compact id fallback for a subagent the Host has no title for. */
    function shortSessionLabel(id) {
      const text = stringValue(id);
      if (text.length <= 16) return text;
      return text.slice(0, 8) + '\u2026' + text.slice(-4);
    }

    function sessionCostChipStyle(state) {
      return Object.assign({}, SESSION_COST_CHIP_STYLE, {
        appearance: 'none',
        WebkitAppearance: 'none',
        border: 0,
        margin: 0,
        cursor: 'pointer',
        background: state.open || state.hovered ? COLORS.fill : 'transparent',
        outline: state.focused ? '2px solid ' + COLORS.brand : 'none',
        outlineOffset: '-2px',
      });
    }

    /** Detail card rendered into its own body root, so the title cluster cannot clip it. */
    function SessionCostDetails(props) {
      const t = props.t;
      const usage = props.usage;
      const anchor = props.anchor;
      const onClose = props.onClose;
      React.useEffect(() => {
        if (typeof document === 'undefined') return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [onClose]);
      if (usage === null || usage === undefined) return null;
      const meta = (part) => t('sessionCost.detailRowMeta', {
        requests: formatCount(part.requests),
        tokens: formatCount(part.promptTokens + part.completionTokens),
      });
      const stat = (label, part) => h(
        'div',
        { key: label, style: { display: 'flex', flexDirection: 'column', gap: '1px' } },
        h(
          'div',
          { style: SESSION_COST_POPOVER_ROW_STYLE },
          h('span', { style: SESSION_COST_POPOVER_NAME_STYLE }, label),
          h('span', { style: SESSION_COST_POPOVER_AMOUNT_STYLE }, usdText(t, part.costUsd)),
        ),
        h('span', { style: SESSION_COST_POPOVER_META_STYLE }, meta(part)),
      );
      const subagentRows = Array.isArray(usage.subagentSessions) ? usage.subagentSessions : [];
      return h(
        React.Fragment,
        null,
        h('div', { style: SESSION_COST_BACKDROP_STYLE, onClick: onClose, 'aria-hidden': 'true' }),
        h(
          'div',
          {
            role: 'dialog',
            'aria-label': t('sessionCost.detailTitle'),
            'data-openrouter-plus': 'session-cost-details-panel',
            style: Object.assign({}, SESSION_COST_POPOVER_STYLE, { left: anchor.left + 'px', top: anchor.top + 'px' }),
          },
          h(
            'div',
            { style: SESSION_COST_POPOVER_HEAD_STYLE },
            h('span', { style: SESSION_COST_POPOVER_TITLE_STYLE }, t('sessionCost.detailTitle')),
            h('button', { type: 'button', style: SESSION_COST_POPOVER_CLOSE_STYLE, 'aria-label': t('sessionCost.detailClose'), onClick: onClose }, '\u00d7'),
          ),
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
            stat(t('sessionCost.detailTotal'), usage.total),
            stat(t('sessionCost.detailOwn'), usage.own),
            stat(t('sessionCost.detailSubagents', { count: formatCount(usage.subagents.sessions) }), usage.subagents),
          ),
          h(
            'div',
            { style: SESSION_COST_POPOVER_SECTION_STYLE },
            h('span', { style: SESSION_COST_POPOVER_LABEL_STYLE }, t('sessionCost.detailSubagentTitle')),
            subagentRows.length === 0
              ? h('p', { style: SESSION_COST_POPOVER_NOTE_STYLE }, t('sessionCost.detailSubagentsEmpty'))
              : subagentRows.map((row) => {
                  const name = stringValue(row.name).trim();
                  const title = stringValue(row.title).trim();
                  /* Prefer the subagent's own title, then its catalog name, then a short
                     Session id. When both title and name exist, the name rides the meta line. */
                  const label = title !== ''
                    ? title
                    : name !== ''
                      ? name
                      : t('sessionCost.detailSubagentFallback', { id: shortSessionLabel(row.session) });
                  const metaText = (title !== '' && name !== '' && name !== title ? name + ' · ' : '') + meta(row);
                  return h(
                    'div',
                    { key: row.session, title: row.session, style: { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 } },
                    h(
                      'div',
                      { style: SESSION_COST_POPOVER_ROW_STYLE },
                      h('span', { style: SESSION_COST_POPOVER_NAME_STYLE }, label),
                      h('span', { style: SESSION_COST_POPOVER_AMOUNT_STYLE }, usdText(t, row.costUsd)),
                    ),
                    h('span', { style: SESSION_COST_POPOVER_META_STYLE }, metaText),
                  );
                }),
          ),
          h('p', { style: SESSION_COST_POPOVER_NOTE_STYLE }, t('sessionCost.detailNote')),
        ),
      );
    }

    function createSessionCostPopoverMount() {
      let host = null;
      let root = null;
      let current = null;
      const available = ReactDOM !== null && typeof document !== 'undefined';

      function close() {
        if (root !== null) root.render(null);
        current = null;
      }

      function render() {
        if (root === null || current === null) return;
        const onClose = current.onClose;
        root.render(h(SessionCostDetails, {
          t: current.t,
          usage: current.usage,
          anchor: current.anchor,
          onClose: () => {
            close();
            if (typeof onClose === 'function') onClose();
          },
        }));
      }

      function open(options) {
        if (!available || options === null || options === undefined) return false;
        if (options.usage === null || options.usage === undefined || options.anchor === null || options.anchor === undefined) return false;
        if (host === null) {
          host = document.createElement('div');
          host.setAttribute('data-openrouter-plus', 'session-cost-popover');
          document.body.appendChild(host);
          root = ReactDOM.createRoot(host);
        }
        current = { t: options.t, usage: options.usage, anchor: options.anchor, onClose: options.onClose };
        render();
        return true;
      }

      function update(options) {
        if (current === null || options === null || options === undefined) return false;
        current = {
          t: options.t,
          usage: options.usage,
          anchor: options.anchor === undefined ? current.anchor : options.anchor,
          onClose: current.onClose,
        };
        render();
        return true;
      }

      function destroy() {
        try {
          if (root !== null) root.unmount();
        } catch (error) {
          /* a root already torn down by the shell */
        }
        root = null;
        if (host !== null && host.parentNode !== null) host.parentNode.removeChild(host);
        host = null;
        current = null;
      }

      return { available, open, update, close, destroy };
    }

    const sessionCostPopoverMount = createSessionCostPopoverMount();

    /** Complete detail card for one response, fetched on open from `/turn-cost`. */
    function TurnCostDetails(props) {
      const t = props.t;
      const sessionId = props.sessionId;
      const turn = props.turn;
      const anchor = props.anchor;
      const onClose = props.onClose;
      const [state, setState] = React.useState({ status: 'loading', detail: null });

      React.useEffect(() => {
        let cancelled = false;
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        setState({ status: 'loading', detail: null });
        (async () => {
          try {
            const response = await fetch(
              controlUrl('/turn-cost?session=' + encodeURIComponent(sessionId) + '&turn=' + encodeURIComponent(String(turn))),
              {
                method: 'GET',
                mode: 'cors',
                cache: 'no-store',
                headers: { accept: 'application/json' },
                signal: controller === null ? undefined : controller.signal,
              },
            );
            if (!response.ok) throw new Error('turn-cost status');
            const payload = await response.json();
            const detail = normalizeTurnUsage(payload);
            if (detail === null) throw new Error('turn-cost shape');
            if (!cancelled) setState({ status: 'ready', detail: detail });
          } catch (error) {
            if (!cancelled) setState({ status: 'error', detail: null });
          }
        })();
        return () => {
          cancelled = true;
          if (controller !== null) {
            try {
              controller.abort();
            } catch (error) {
              /* already settled */
            }
          }
        };
      }, [sessionId, turn]);

      React.useEffect(() => {
        if (typeof document === 'undefined') return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [onClose]);

      const callsWord = (count) => (count === 1 ? t('turnCost.callOne') : t('turnCost.callMany'));
      const tokensText = (part) => t('turnCost.detailTokens', {
        input: formatCount(part.promptTokens),
        output: formatCount(part.completionTokens),
      });
      const extraLines = (part) => {
        const lines = [];
        if (part.cacheReadTokens > 0 || part.cacheWriteTokens > 0) {
          lines.push(
            h('span', { key: 'cache', style: SESSION_COST_POPOVER_META_STYLE },
              t('turnCost.detailCache', {
                cacheRead: formatCount(part.cacheReadTokens),
                cacheWrite: formatCount(part.cacheWriteTokens),
              })),
          );
        }
        if (part.reasoningTokens > 0) {
          lines.push(
            h('span', { key: 'reasoning', style: SESSION_COST_POPOVER_META_STYLE },
              t('turnCost.detailReasoning', { reasoning: formatCount(part.reasoningTokens) })),
          );
        }
        return lines;
      };

      const header = h(
        'div',
        { style: SESSION_COST_POPOVER_HEAD_STYLE },
        h('span', { style: SESSION_COST_POPOVER_TITLE_STYLE }, t('turnCost.detailTitle')),
        h('button', { type: 'button', style: SESSION_COST_POPOVER_CLOSE_STYLE, 'aria-label': t('turnCost.detailClose'), onClick: onClose }, '\u00d7'),
      );

      let body = null;
      if (state.status === 'loading') {
        body = h('p', { style: SESSION_COST_POPOVER_NOTE_STYLE }, t('turnCost.detailLoading'));
      } else if (state.detail === null) {
        body = h('p', { style: SESSION_COST_POPOVER_NOTE_STYLE }, t('turnCost.detailError'));
      } else {
        const detail = state.detail;
        const models = detail.models.map((row, index) => h(
          'div',
          { key: row.model === '' ? 'model-' + String(index) : row.model, title: row.model, style: { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 } },
          h(
            'div',
            { style: SESSION_COST_POPOVER_ROW_STYLE },
            h('span', { style: SESSION_COST_POPOVER_NAME_STYLE }, row.model === '' ? t('common.notAvailable') : row.model),
            h('span', { style: SESSION_COST_POPOVER_AMOUNT_STYLE }, usdText(t, row.costUsd)),
          ),
          h('span', { style: SESSION_COST_POPOVER_META_STYLE },
            t('turnCost.detailRequests', { count: formatCount(row.requests), calls: callsWord(row.requests) }) + ' \u00b7 ' + tokensText(row)),
          extraLines(row),
        ));
        const calls = detail.calls.map((call, index) => h(
          'div',
          { key: String(index), style: { display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 } },
          h(
            'div',
            { style: SESSION_COST_POPOVER_ROW_STYLE },
            h('span', { style: SESSION_COST_POPOVER_NAME_STYLE }, call.model === '' ? t('turnCost.detailCall', { index: formatCount(index + 1) }) : call.model),
            h('span', { style: SESSION_COST_POPOVER_AMOUNT_STYLE }, usdText(t, call.costUsd)),
          ),
          h('span', { style: SESSION_COST_POPOVER_META_STYLE },
            [
              t('turnCost.detailCall', { index: formatCount(index + 1) }),
              call.providerName,
              call.servedTier,
              clockTime(call.at),
            ].filter((value) => value !== '').join(' \u00b7 ')),
          h('span', { style: SESSION_COST_POPOVER_META_STYLE }, tokensText(call)),
          extraLines(call),
        ));
        body = h(
          React.Fragment,
          null,
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
            h(
              'div',
              { style: SESSION_COST_POPOVER_ROW_STYLE },
              h('span', { style: SESSION_COST_POPOVER_NAME_STYLE }, t('turnCost.detailTotal')),
              h('span', { style: SESSION_COST_POPOVER_AMOUNT_STYLE }, usdText(t, detail.total.costUsd)),
            ),
            h('span', { style: SESSION_COST_POPOVER_META_STYLE },
              t('turnCost.detailRequests', { count: formatCount(detail.total.requests), calls: callsWord(detail.total.requests) })),
            h('span', { style: SESSION_COST_POPOVER_META_STYLE }, tokensText(detail.total)),
            extraLines(detail.total),
          ),
          h(
            'div',
            { style: SESSION_COST_POPOVER_SECTION_STYLE },
            h('span', { style: SESSION_COST_POPOVER_LABEL_STYLE }, t('turnCost.detailModelsTitle')),
            models.length === 0
              ? h('p', { style: SESSION_COST_POPOVER_NOTE_STYLE }, t('turnCost.detailModelsEmpty'))
              : models,
          ),
          h(
            'div',
            { style: SESSION_COST_POPOVER_SECTION_STYLE },
            h('span', { style: SESSION_COST_POPOVER_LABEL_STYLE }, t('turnCost.detailCallsTitle', { count: formatCount(detail.calls.length) })),
            calls.length === 0
              ? h('p', { style: SESSION_COST_POPOVER_NOTE_STYLE }, t('turnCost.detailModelsEmpty'))
              : calls,
          ),
          h('p', { style: SESSION_COST_POPOVER_NOTE_STYLE }, t('sessionCost.detailNote')),
        );
      }

      const placement = anchor.bottom !== undefined
        ? { left: anchor.left + 'px', bottom: anchor.bottom + 'px' }
        : { left: anchor.left + 'px', top: anchor.top + 'px' };
      return h(
        React.Fragment,
        null,
        h('div', { style: SESSION_COST_BACKDROP_STYLE, onClick: onClose, 'aria-hidden': 'true' }),
        h(
          'div',
          {
            role: 'dialog',
            'aria-label': t('turnCost.detailTitle'),
            'data-openrouter-plus': 'turn-cost-details-panel',
            style: Object.assign({}, SESSION_COST_POPOVER_STYLE, {
              width: 'min(420px, calc(100vw - 16px))',
            }, finiteNumber(anchor.maxHeight) === null ? {} : { maxHeight: anchor.maxHeight + 'px' }, placement),
          },
          header,
          body,
        ),
      );
    }

    function createTurnCostPopoverMount() {
      let host = null;
      let root = null;
      const available = ReactDOM !== null && typeof document !== 'undefined';

      function close() {
        if (root !== null) root.render(null);
      }

      function open(options) {
        if (!available || options === null || options === undefined) return false;
        if (options.sessionId === '' || !Number.isFinite(options.turn) || options.anchor === null || options.anchor === undefined) return false;
        if (host === null) {
          host = document.createElement('div');
          host.setAttribute('data-openrouter-plus', 'turn-cost-popover');
          document.body.appendChild(host);
          root = ReactDOM.createRoot(host);
        }
        const onClose = options.onClose;
        root.render(h(TurnCostDetails, {
          t: options.t,
          sessionId: options.sessionId,
          turn: options.turn,
          anchor: options.anchor,
          onClose: () => {
            close();
            if (typeof onClose === 'function') onClose();
          },
        }));
        return true;
      }

      function destroy() {
        try {
          if (root !== null) root.unmount();
        } catch (error) {
          /* a root already torn down by the shell */
        }
        root = null;
        if (host !== null && host.parentNode !== null) host.parentNode.removeChild(host);
        host = null;
      }

      return { available, open, close, destroy };
    }

    const turnCostPopoverMount = createTurnCostPopoverMount();

    /** Title-adjacent Session header readout: combined cost for this Session tree. */
    function SessionCostChip(props) {
      const t = props.t;
      const usage = useSessionCost(props.sessionId);
      const summary = sessionCostSummary(t, usage);
      const [open, setOpen] = React.useState(false);
      const [hovered, setHovered] = React.useState(false);
      const [focused, setFocused] = React.useState(false);
      const chipRef = React.useRef(null);

      const anchorFor = () => {
        const node = chipRef.current;
        if (node !== null && node !== undefined && typeof node.getBoundingClientRect === 'function' && typeof window !== 'undefined') {
          const rect = node.getBoundingClientRect();
          const viewport = Number(window.innerWidth) || 0;
          const maxLeft = Math.max(8, viewport - 368);
          return {
            left: Math.max(8, Math.min(Math.round(rect.left), maxLeft)),
            top: Math.max(8, Math.round(rect.bottom + 6)),
          };
        }
        return { left: 16, top: 48 };
      };

      const toggle = () => {
        if (open) {
          setOpen(false);
          sessionCostPopoverMount.close();
          return;
        }
        if (!sessionCostPopoverMount.available) return;
        const opened = sessionCostPopoverMount.open({
          t: t,
          usage: usage,
          anchor: anchorFor(),
          onClose: () => setOpen(false),
        });
        if (opened) setOpen(true);
      };

      React.useEffect(() => {
        if (!open) return undefined;
        if (usage === null || summary === null) {
          sessionCostPopoverMount.close();
          setOpen(false);
          return undefined;
        }
        sessionCostPopoverMount.update({ t: t, usage: usage, anchor: anchorFor() });
        return undefined;
      }, [open, usage]);

      React.useEffect(() => () => {
        if (open) sessionCostPopoverMount.close();
      }, [open]);

      if (summary === null) return null;
      return h(
        'button',
        {
          ref: chipRef,
          type: 'button',
          'data-openrouter-plus': 'session-cost',
          title: summary.title,
          'aria-label': summary.title + ' \u2014 ' + t('sessionCost.detailOpenAria'),
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          onClick: toggle,
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
          onFocus: () => setFocused(true),
          onBlur: () => setFocused(false),
          style: sessionCostChipStyle({ open: open, hovered: hovered, focused: focused }),
        },
        h('span', { style: SESSION_COST_LABEL_STYLE }, summary.label),
        h('span', { style: SESSION_COST_AMOUNT_STYLE }, summary.amount),
        h('span', { 'aria-hidden': 'true', style: { color: COLORS.tertiary, font: FONTS.tiny } }, open ? '\u25b4' : '\u25be'),
      );
    }

    /** Quiet, click-open cost line at the end of a completed assistant response. */
    function TurnCostNotice(props) {
      const t = props.t;
      const usage = useSessionCost(props.sessionId);
      /* The slot hands over the resolved TurnLocation; its number is `turn.turn`. */
      const row = turnCostRow(usage, props.turn);
      const summary = turnCostSummary(t, row);
      const [open, setOpen] = React.useState(false);
      const [hovered, setHovered] = React.useState(false);
      const [focused, setFocused] = React.useState(false);
      const buttonRef = React.useRef(null);
      const sessionId = stringValue(props.sessionId).trim();
      const turn = turnNumberOf(props.turn);

      const anchorFor = () => {
        const node = buttonRef.current;
        if (node !== null && node !== undefined && typeof node.getBoundingClientRect === 'function' && typeof window !== 'undefined') {
          const rect = node.getBoundingClientRect();
          const viewportWidth = Number(window.innerWidth) || 0;
          const viewportHeight = Number(window.innerHeight) || 0;
          const maxLeft = Math.max(8, viewportWidth - 428);
          const left = Math.max(8, Math.min(Math.round(rect.left), maxLeft));
          const spaceBelow = Math.max(0, viewportHeight - rect.bottom - 6);
          const spaceAbove = Math.max(0, rect.top - 6);
          if (spaceBelow < 360 && spaceAbove > spaceBelow) {
            return {
              left: left,
              bottom: Math.max(8, Math.round(viewportHeight - rect.top + 6)),
              maxHeight: Math.max(180, Math.min(560, Math.round(spaceAbove), Math.round(viewportHeight * 0.7))),
            };
          }
          return {
            left: left,
            top: Math.max(8, Math.round(rect.bottom + 6)),
            maxHeight: Math.max(180, Math.min(560, Math.round(spaceBelow), Math.round(viewportHeight * 0.7))),
          };
        }
        return { left: 16, top: 48, maxHeight: 420 };
      };

      const toggle = () => {
        if (open) {
          setOpen(false);
          turnCostPopoverMount.close();
          return;
        }
        if (!turnCostPopoverMount.available || sessionId === '' || turn === null) return;
        const opened = turnCostPopoverMount.open({
          t: t,
          sessionId: sessionId,
          turn: turn,
          anchor: anchorFor(),
          onClose: () => setOpen(false),
        });
        if (opened) setOpen(true);
      };

      React.useEffect(() => () => {
        if (open) turnCostPopoverMount.close();
      }, [open]);

      if (summary === null) return null;
      return h(
        'button',
        {
          ref: buttonRef,
          type: 'button',
          'data-openrouter-plus': 'turn-cost',
          title: summary.title,
          'aria-label': summary.title + ' \u2014 ' + t('turnCost.detailOpenAria'),
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          onClick: toggle,
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
          onFocus: () => setFocused(true),
          onBlur: () => setFocused(false),
          style: turnCostChipStyle({ open: open, hovered: hovered, focused: focused }),
        },
        h('span', { style: TURN_COST_LABEL_STYLE }, summary.label),
        h('span', { style: TURN_COST_AMOUNT_STYLE }, summary.amount),
        h('span', { 'aria-hidden': 'true', style: { color: COLORS.tertiary, font: FONTS.tiny } }, open ? '\u25b4' : '\u25be'),
      );
    }

    /**
     * The sidebar foot card: today's spend and the models that produced it.
     *
     * It owns one chained-setTimeout poll of `/status` (never `setInterval`, so a slow relay
     * cannot stack probes) in the same request shape the settings page uses. Nothing renders
     * until three Host facts line up — the flag is on, the relay owns a socket, and the
     * payload carries a cost — so a Host from before this feature draws no card at all
     * rather than a confident `$0.00`.
     */
    function UsageCard(props) {
      const t = props.t;
      /* The shell computes `wide` as `!collapsed` for the sidebar (frozen through its
         150 ms collapse animation), so `wide === false` is exactly the 56 px rail — where a
         money row cannot live and footer actions are shrunk and centred instead. A shell
         that predates the prop passes nothing, which is treated as wide. */
      const wide = props.wide !== false;

      const [usage, setUsage] = React.useState(null);
      const [detailsOpen, setDetailsOpen] = React.useState(false);
      const [hovered, setHovered] = React.useState(false);
      const [focused, setFocused] = React.useState(false);

      React.useEffect(() => {
        let cancelled = false;
        let pollTimer = null;
        let inflight = null;

        const schedule = (delayMs) => {
          if (cancelled) return;
          if (pollTimer !== null) clearTimeout(pollTimer);
          pollTimer = setTimeout(() => {
            pollTimer = null;
            void tick();
          }, delayMs);
        };

        const load = async () => {
          const controller = new AbortController();
          inflight = controller;
          const timer = setTimeout(() => {
            try {
              controller.abort();
            } catch (error) {
              /* already settled */
            }
          }, STATUS_TIMEOUT_MS);
          try {
            /* No origin is prepended: the control API is mounted on this document's own
               origin (`CONTROL_BASE` is empty), exactly as the settings page calls it. */
            const response = await fetch(controlUrl('/status'), {
              method: 'GET',
              mode: 'cors',
              cache: 'no-store',
              headers: { accept: 'application/json' },
              signal: controller.signal,
            });
            if (!response.ok) return null;
            let payload = null;
            try {
              payload = await response.json();
            } catch (error) {
              payload = null;
            }
            return normalizeUsageStatus(payload);
          } finally {
            clearTimeout(timer);
            if (inflight === controller) inflight = null;
          }
        };

        async function tick() {
          if (cancelled) return;
          /* A background tab relays nothing, so it also asks nothing; the chain stays alive
             and the first tick after the tab is visible again is at most one interval away. */
          const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
          if (!hidden) {
            let next = null;
            try {
              next = await load();
            } catch (error) {
              /* A refusal, a timeout or a reloading Host means "not now": the card draws
                 nothing and the next tick asks again. Nothing is logged — see the gate. */
              next = null;
            }
            if (cancelled) return;
            setUsage(next);
          }
          schedule(USAGE_POLL_INTERVAL_MS);
        }

        schedule(0);

        return () => {
          cancelled = true;
          if (pollTimer !== null) clearTimeout(pollTimer);
          pollTimer = null;
          if (inflight !== null) {
            try {
              inflight.abort();
            } catch (error) {
              /* already settled */
            }
            inflight = null;
          }
        };
      }, []);

      /* A relay that stops answering has nothing to show: close the dialog rather than hold
         a frozen snapshot of a service that is gone. Only a *transition* counts — a card that
         remounts with an empty poll (the shell reopening its popover) must not close a dialog
         the reader is looking at. */
      const hadUsage = React.useRef(false);
      React.useEffect(() => {
        if (usage !== null) {
          hadUsage.current = true;
          return;
        }
        setDetailsOpen(false);
        if (hadUsage.current) usageDialogMount.close();
        hadUsage.current = false;
      }, [usage]);

      const closeDetails = React.useCallback(() => setDetailsOpen(false), []);

      if (!wide || usage === null) return null;

      const todayText = usdText(t, usage.todayUsd);

      return h(
        'div',
        { style: USAGE_CARD_STYLE },
        h(
          'button',
          {
            type: 'button',
            'aria-haspopup': 'dialog',
            'aria-label': t('usage.openAria', { today: todayText }),
            /* One press, one dialog: the models, the requests and the per-preset split are
               tabs inside the dialog, not a disclosure folded out of the sidebar. */
            onClick: () => {
              /* The card may live inside a shell popover that unmounts on this very press.
                 Opening a root of our own is what keeps the dialog on screen; only a host
                 without react-dom falls back to rendering it in here. */
              if (!usageDialogMount.open(usage, t)) setDetailsOpen(true);
            },
            onMouseEnter: () => setHovered(true),
            onMouseLeave: () => setHovered(false),
            onFocus: () => setFocused(true),
            onBlur: () => setFocused(false),
            style: usageHeaderStyle({ hovered: hovered, focused: focused }),
          },
          h('span', { 'aria-hidden': 'true', style: USAGE_CHEVRON_STYLE }, '\u25b8'),
          h('span', { style: USAGE_TITLE_STYLE }, t('usage.title')),
          h('span', { style: USAGE_AMOUNT_STYLE, title: t('usage.today') }, todayText),
        ),
        detailsOpen ? h(UsageDialog, { t: t, usage: usage, onClose: closeDetails }) : null,
      );
    }

    /**
     * What the card cannot fit: the totals, the per-preset split, and one row per recent
     * relayed request with the raw OpenRouter fields behind a disclosure.
     *
     * It holds no data of its own — the card's poll keeps running while it is open, so the
     * numbers stay live — and its only lifecycle work is the initial focus and Escape.
     */
    function UsageDialog(props) {
      const t = props.t;
      const usage = props.usage;
      const onClose = props.onClose;
      /* One drawer at a time: fifty rows each with a five-field cost block open at once
         would bury the table this dialog exists to show. */
      const [openRow, setOpenRow] = React.useState(-1);
      /* Three views, one dialog. Each tab is one screenful, so money is read as money and
         logs as logs instead of one scroll that mixes the two. */
      const [tab, setTab] = React.useState('models');
      const panelRef = React.useRef(null);

      React.useEffect(() => {
        if (typeof document === 'undefined') return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [onClose]);

      /* A dialog opens where the reader looks: the panel itself, whose own label names it.
         Focus is not trapped past this, so Tab reaches the close button first. */
      React.useEffect(() => {
        const node = panelRef.current;
        if (node === null || node === undefined || typeof node.focus !== 'function') return;
        try {
          node.focus({ preventScroll: true });
        } catch (error) {
          /* an engine that only takes the argument-less form */
        }
      }, []);

      const summary = h(
        'div',
        { key: 'summary', style: STATS_ROW_STYLE },
        h(
          'div',
          { style: STAT_STYLE },
          h('span', { style: STAT_LABEL_STYLE }, t('usage.today')),
          h('span', { style: { font: FONTS.metric } }, usdText(t, usage.todayUsd)),
        ),
        h(
          'div',
          { style: STAT_STYLE },
          h('span', { style: STAT_LABEL_STYLE }, t('usage.total')),
          h('span', { style: { font: FONTS.metric } }, usdText(t, usage.totalUsd)),
        ),
      );

      /* Models: what each model that answered today cost, and the token mix behind it. */
      /* Models as a table: one row per model, and the columns carry the numbers the card
         used to jam into a sentence. The footer totals the day, so nobody has to add a
         column up by eye. */
      const modelRows = usage.byModel.map((row) =>
        h(
          'tr',
          { key: row.model },
          h(
            'td',
            { style: TD_STYLE },
            h(
              'div',
              {
                style: Object.assign({}, codeStyle, {
                  maxWidth: '240px',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }),
                title: row.model,
              },
              row.model,
            ),
          ),
          h('td', { style: TD_RIGHT_STYLE }, compactTokens(row.promptTokens)),
          h('td', { style: TD_RIGHT_STYLE }, compactTokens(row.cacheReadTokens)),
          h('td', { style: TD_RIGHT_STYLE }, compactTokens(row.cacheWriteTokens)),
          h('td', { style: TD_RIGHT_STYLE }, compactTokens(row.completionTokens)),
          h('td', { style: TD_RIGHT_STYLE }, formatCount(row.requests)),
          h('td', { style: TD_RIGHT_STYLE }, usdText(t, row.costUsd)),
        ),
      );
      const modelTotals = usage.byModel.reduce(
        (total, row) => ({
          promptTokens: total.promptTokens + row.promptTokens,
          cacheReadTokens: total.cacheReadTokens + row.cacheReadTokens,
          cacheWriteTokens: total.cacheWriteTokens + row.cacheWriteTokens,
          completionTokens: total.completionTokens + row.completionTokens,
          requests: total.requests + row.requests,
        }),
        { promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, completionTokens: 0, requests: 0 },
      );
      const modelsSection =
        usage.byModel.length === 0
          ? h('p', { style: USAGE_EMPTY_STYLE }, t('usage.empty'))
          : h(
              'div',
              { style: USAGE_TABLE_SCROLL_STYLE },
              h(
                'table',
                { style: USAGE_TABLE_STYLE },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', { scope: 'col', style: TH_STYLE }, t('recent.column.model')),
                    h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('usage.column.input')),
                    h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('usage.column.cacheRead')),
                    h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('usage.column.cacheWrite')),
                    h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('usage.column.output')),
                    h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('usage.column.requests')),
                    h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('usage.column.cost')),
                  ),
                ),
                h('tbody', null, modelRows),
                h(
                  'tfoot',
                  null,
                  h(
                    'tr',
                    null,
                    h('td', { style: Object.assign({}, TD_STYLE, { color: COLORS.secondary }) }, t('usage.totalsRow')),
                    h('td', { style: TD_RIGHT_STYLE }, compactTokens(modelTotals.promptTokens)),
                    h('td', { style: TD_RIGHT_STYLE }, compactTokens(modelTotals.cacheReadTokens)),
                    h('td', { style: TD_RIGHT_STYLE }, compactTokens(modelTotals.cacheWriteTokens)),
                    h('td', { style: TD_RIGHT_STYLE }, compactTokens(modelTotals.completionTokens)),
                    h('td', { style: TD_RIGHT_STYLE }, formatCount(modelTotals.requests)),
                    h('td', { style: TD_RIGHT_STYLE }, usdText(t, usage.todayUsd)),
                  ),
                ),
              ),
            );

      /* Presets: which routing outcome the money actually went through. */
      const presetsSection =
        usage.byTier.length === 0
          ? h('p', { style: USAGE_EMPTY_STYLE }, t('usage.byTierEmpty'))
          : h(
              'ul',
              { style: USAGE_TIER_LIST_STYLE },
              usage.byTier.map((row) =>
                h(
                  'li',
                  { key: row.tier, style: USAGE_TIER_ROW_STYLE },
                  h('span', { style: USAGE_TIER_LABEL_STYLE }, usageTierLabel(t, row.tier)),
                  h('span', { style: USAGE_TIER_META_STYLE }, t('usage.requests', { count: formatCount(row.requests) })),
                  h('span', { style: USAGE_TIER_COST_STYLE }, usdText(t, row.costUsd)),
                ),
              ),
            );

      /* Sessions: the same money cut by the conversation that spent it. The relay learns the
         session from the request envelope, so this cut needs no join with the Host. */
      const sessionsSection =
        usage.bySession.length === 0
          ? h('p', { style: USAGE_EMPTY_STYLE }, t('usage.sessionsEmpty'))
          : h(
              'div',
              { style: USAGE_TABLE_SCROLL_STYLE },
              h(
                'table',
                { style: USAGE_TABLE_STYLE },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', { scope: 'col', style: TH_STYLE }, t('usage.column.sessionName')),
                    h('th', { scope: 'col', style: TH_STYLE }, t('usage.column.session')),
                    h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('usage.column.requests')),
                    h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('recent.column.tokens')),
                    h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('usage.column.cost')),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  usage.bySession.map((row) =>
                    h(
                      'tr',
                      { key: row.session },
                      h(
                        'td',
                        { style: TD_STYLE },
                        h(
                          'div',
                          {
                            style: {
                              maxWidth: '220px',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            },
                            title: row.title === '' ? undefined : row.title,
                          },
                          row.title === '' ? t('common.notAvailable') : row.title,
                        ),
                      ),
                      h(
                        'td',
                        { style: TD_STYLE },
                        h(
                          'div',
                          {
                            style: Object.assign({}, codeStyle, {
                              maxWidth: '240px',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }),
                            title: row.session,
                          },
                          row.session,
                        ),
                      ),
                      h('td', { style: TD_RIGHT_STYLE }, formatCount(row.requests)),
                      h('td', { style: TD_RIGHT_STYLE }, compactTokens(row.promptTokens + row.completionTokens)),
                      h('td', { style: TD_RIGHT_STYLE }, usdText(t, row.costUsd)),
                    ),
                  ),
                ),
              ),
            );

      const rawField = (label, value) =>
        h(
          'div',
          { key: label, style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
          h('span', { style: USAGE_RAW_LABEL_STYLE }, label),
          h('span', { style: USAGE_RAW_VALUE_STYLE }, value),
        );

      const rows = [];
      if (usage.recent.length === 0) {
        rows.push(
          h(
            'tr',
            { key: 'empty' },
            h(
              'td',
              { colSpan: 11, style: Object.assign({}, TD_STYLE, { color: COLORS.secondary }) },
              t('recent.empty'),
            ),
          ),
        );
      } else {
        usage.recent.forEach((entry, index) => {
          const time = clockTime(entry.at);
          const timeText = time === '' ? t('common.notAvailable') : time;
          /* The preset is the outcome a person picked; the wire tier only exists for the
             presets that send one, so it is the fallback label. */
          const preset = presetFromLegacyTier(entry.preset);
          const presetLabel = preset === null ? usageTierLabel(t, entry.tier) : t('preset.' + preset);
          /* A served tier that differs from the sent one is the "the provider shed this
             request" case: OpenRouter answered on a different endpoint than asked for. Raw
             names on both sides, because that difference is the information. */
          const sentTier = entry.tier === null ? '' : entry.tier;
          const shed = entry.servedTier !== '' && entry.servedTier.toLowerCase() !== sentTier.toLowerCase();
          const promptTokens = entry.promptTokens;
          const completionTokens = entry.completionTokens;
          const tokenTotal =
            promptTokens === null && completionTokens === null
              ? null
              : (promptTokens === null ? 0 : promptTokens) + (completionTokens === null ? 0 : completionTokens);
          const open = openRow === index;
          const rawId = 'openrouter-plus-usage-raw-' + String(index);
          const modelText = entry.model === '' ? t('common.notAvailable') : entry.model;
          const sessionFull = entry.sessionId === '' ? '' : entry.sessionId;
          /* The name is what an operator recognises a conversation by; the id is the
             fallback for a Session the Host has no title for (a subagent, a sweep). It used
             to be the other way round, which made every row read `session-a1c2e594-\u2026`
             with the actual name demoted to a caption underneath. */
          const sessionShort = sessionFull === ''
            ? ''
            : sessionFull.length > 12
              ? sessionFull.slice(0, 8) + '\u2026'
              : sessionFull;
          const sessionText = entry.sessionTitle !== ''
            ? entry.sessionTitle
            : sessionShort === ''
              ? t('common.notAvailable')
              : sessionShort;

          rows.push(
            h(
              'tr',
              { key: 'row-' + String(index) },
              h(
                'td',
                { style: Object.assign({}, TD_STYLE, { width: '20px', paddingRight: '2px' }) },
                h(
                  'button',
                  {
                    type: 'button',
                    'aria-expanded': open,
                    'aria-controls': rawId,
                    'aria-label': t('usage.rowDetailAria', { time: timeText }),
                    onClick: () => setOpenRow(open ? -1 : index),
                    style: USAGE_TRIGGER_STYLE,
                  },
                  h('span', { 'aria-hidden': 'true' }, open ? '\u25be' : '\u25b8'),
                ),
              ),
              h('td', { style: Object.assign({}, TD_STYLE, { whiteSpace: 'nowrap' }) }, timeText),
              h(
                'td',
                { style: TD_STYLE },
                h(
                  'div',
                  {
                    style: Object.assign({}, codeStyle, {
                      maxWidth: '220px',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }),
                    title: modelText,
                  },
                  modelText,
                ),
              ),
              h(
                'td',
                { style: TD_STYLE },
                entry.providerName === ''
                  ? t('common.notAvailable')
                  : h(
                      'div',
                      {
                        style: {
                          maxWidth: '110px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        },
                        title: entry.providerName,
                      },
                      entry.providerName,
                    ),
              ),
              h(
                'td',
                { style: TD_STYLE },
                h('span', { style: BADGE_STYLE }, presetLabel),
                shed
                  ? h(
                      'div',
                      { style: { color: COLORS.secondary, font: FONTS.tiny } },
                      t('usage.servedAs', { tier: entry.servedTier }),
                    )
                  : null,
              ),
              h(
                'td',
                {
                  style: Object.assign({}, TD_STYLE, { whiteSpace: 'nowrap' }),
                  title: sessionFull === '' ? undefined : sessionFull,
                },
                sessionText,
                entry.sessionTitle === '' || sessionShort === ''
                  ? null
                  : h(
                      'div',
                      {
                        style: {
                          color: COLORS.secondary,
                          font: FONTS.tiny,
                          maxWidth: '130px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        },
                      },
                      sessionShort,
                    ),
              ),
              h(
                'td',
                {
                  style: Object.assign({}, TD_STYLE, {
                    color: entry.status !== null && entry.status >= 400 ? COLORS.error : COLORS.primary,
                  }),
                },
                entry.status === null ? t('common.notAvailable') : String(entry.status),
              ),
              h(
                'td',
                { style: TD_RIGHT_STYLE },
                entry.ms === null ? t('common.notAvailable') : t('common.ms', { value: formatCount(entry.ms) }),
              ),
              h('td', { style: TD_STYLE }, entry.streaming ? t('recent.stream') : t('common.notAvailable')),
              h('td', { style: TD_RIGHT_STYLE }, usdText(t, entry.costUsd)),
              h(
                'td',
                {
                  style: TD_RIGHT_STYLE,
                  title:
                    tokenTotal === null
                      ? undefined
                      : t('usage.tokensTitle', {
                          input: formatCount(promptTokens),
                          cacheRead: formatCount(entry.cacheReadTokens),
                          cacheWrite: formatCount(entry.cacheWriteTokens),
                          output: formatCount(completionTokens),
                        }),
                },
                tokenTotal === null ? t('usage.notReported') : formatCount(tokenTotal),
              ),
            ),
          );

          if (!open) return;
          rows.push(
            h(
              'tr',
              { key: 'raw-' + String(index) },
              h(
                'td',
                { colSpan: 9, style: { padding: 0, borderBottom: '1px solid ' + COLORS.border } },
                h(
                  'div',
                  { id: rawId, style: USAGE_RAW_STYLE },
                  h('span', { style: USAGE_RAW_HEADING_STYLE }, t('usage.rawFields')),
                  rawField(
                    t('usage.servedModel'),
                    entry.servedModel !== '' ? entry.servedModel : entry.model !== '' ? entry.model : t('usage.notReported'),
                  ),
                  rawField(t('usage.servedTier'), entry.servedTier === '' ? t('usage.notReported') : entry.servedTier),
                  rawField(t('usage.byok'), entry.byok ? t('usage.yes') : t('usage.no')),
                  rawField(t('usage.genId'), entry.genId === '' ? t('usage.notReported') : entry.genId),
                  h(
                    'span',
                    { style: Object.assign({}, USAGE_RAW_HEADING_STYLE, { paddingTop: '6px' }) },
                    t('usage.costDetails'),
                  ),
                  /* Two separate charges: what OpenRouter billed for the relayed call, and
                     what the caller's own provider key paid for the upstream leg. Never
                     summed — with BYOK the second one is the caller's bill, not OpenRouter's. */
                  rawField(t('usage.costTotal'), usdText(t, entry.costUsd)),
                  rawField(t('usage.costUpstream'), usdText(t, entry.upstreamCostUsd)),
                  rawField(t('usage.costPrompt'), usdText(t, entry.promptCostUsd)),
                  rawField(t('usage.costCompletion'), usdText(t, entry.completionCostUsd)),
                  rawField(t('usage.costTool'), usdText(t, entry.toolCostUsd)),
                  entry.byok ? h('p', { style: USAGE_RAW_NOTE_STYLE }, t('usage.byokNote')) : null,
                ),
              ),
            ),
          );
        });
      }

      const recentSection = h(
        'div',
        { key: 'recent', style: USAGE_SECTION_STYLE },
        h(
          'div',
          { style: USAGE_TABLE_SCROLL_STYLE },
          h(
            'table',
            { style: USAGE_TABLE_STYLE },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', { scope: 'col', style: TH_STYLE }, h('span', { style: visuallyHidden }, t('usage.rawFields'))),
                h('th', { scope: 'col', style: TH_STYLE }, t('usage.column.time')),
                h('th', { scope: 'col', style: TH_STYLE }, t('recent.column.model')),
                h('th', { scope: 'col', style: TH_STYLE }, t('usage.column.provider')),
                h('th', { scope: 'col', style: TH_STYLE }, t('recent.column.tier')),
                h('th', { scope: 'col', style: TH_STYLE }, t('usage.column.session')),
                h('th', { scope: 'col', style: TH_STYLE }, t('recent.column.status')),
                h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('recent.column.ms')),
                h('th', { scope: 'col', style: TH_STYLE }, t('usage.column.stream')),
                h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('usage.column.cost')),
                h('th', { scope: 'col', style: TH_RIGHT_STYLE }, t('recent.column.tokens')),
              ),
            ),
            h('tbody', null, rows),
          ),
        ),
      );

      /* Tabs, not one long scroll: Models answers "what cost money", Requests answers "which
         call", Presets answers "which routing outcome". The split keeps each panel a reader
         can take in at once. */
      const USAGE_TAB_IDS = ['models', 'requests', 'presets', 'sessions'];
      const tabBar = h(
        'div',
        { role: 'tablist', 'aria-label': t('usage.tabsLabel'), style: USAGE_TAB_BAR_STYLE },
        USAGE_TAB_IDS.map((id) =>
          h(
            'button',
            {
              key: id,
              id: USAGE_TAB_ID_PREFIX + id,
              type: 'button',
              role: 'tab',
              'aria-selected': tab === id,
              'aria-controls': USAGE_TAB_PANEL_ID,
              onClick: () => setTab(id),
              style: usageTabStyle(tab === id),
            },
            t('usage.tab.' + id),
          ),
        ),
      );
      const panels = { models: modelsSection, requests: recentSection, presets: presetsSection, sessions: sessionsSection };
      const panel = h(
        'div',
        {
          role: 'tabpanel',
          id: USAGE_TAB_PANEL_ID,
          'aria-labelledby': USAGE_TAB_ID_PREFIX + tab,
          style: USAGE_TAB_PANEL_STYLE,
        },
        panels[tab],
      );

      return h(
        'div',
        {
          style: USAGE_OVERLAY_STYLE,
          onMouseDown: (event) => {
            /* A press that starts on the backdrop closes it; one that starts inside the
               panel and ends here (a text selection dragged out) must not. */
            if (event.target === event.currentTarget) onClose();
          },
        },
        h(
          'div',
          {
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('usage.dialogTitle'),
            tabIndex: -1,
            ref: panelRef,
            style: USAGE_DIALOG_STYLE,
          },
          h(
            'div',
            { style: USAGE_DIALOG_HEAD_STYLE },
            h('h3', { style: USAGE_DIALOG_TITLE_STYLE }, t('usage.dialogTitle')),
            h(ActionButton, { label: t('usage.close'), ariaLabel: t('usage.close'), onClick: onClose }),
          ),
          summary,
          tabBar,
          panel,
        ),
      );
    }

    /**
     * The details dialog has to outlive the card that opens it.
     *
     * The card sits in `sidebar.footer.action`, and a shell is free to host that slot inside
     * a popover that unmounts on the next outside press — including the press on our own
     * Details button. A dialog rendered in the card's subtree would die with the card, so it
     * is mounted into a root of its own on `document.body` and owned by this module instead:
     * opening it is a call, not a card state change, and only closing it removes the dialog.
     * That also takes it out of any `[data-...-part~=foot-area]` subtree a skin styles.
     *
     * @returns {{ available: boolean, open: (usage: object, t: Function) => boolean,
     *   close: () => void, destroy: () => void }}
     */
    function createUsageDialogMount() {
      let host = null;
      let root = null;
      const available = ReactDOM !== null && typeof document !== 'undefined';

      function close() {
        /* Keep the root: reopening is common, and unmounting would throw away the container
           the shell already painted over. `render(null)` takes the dialog down. */
        if (root !== null) root.render(null);
      }

      function open(usage, t) {
        if (!available || usage === null || usage === undefined) return false;
        if (host === null) {
          host = document.createElement('div');
          host.setAttribute('data-openrouter-plus', 'usage-dialog');
          document.body.appendChild(host);
          root = ReactDOM.createRoot(host);
        }
        root.render(h(UsageDialog, { t: t, usage: usage, onClose: close }));
        return true;
      }

      function destroy() {
        try {
          if (root !== null) root.unmount();
        } catch (error) {
          /* a root already torn down by the shell */
        }
        root = null;
        if (host !== null && host.parentNode !== null) host.parentNode.removeChild(host);
        host = null;
      }

      return { available, open, close, destroy };
    }

    const usageDialogMount = createUsageDialogMount();

    /* -------------------------------------------------------------------- plugin */

    return {
      inject: ['slots', 'locale'],
      /* Pure payload readers, exported only so `test/client.test.mjs` can pin the shape
         tolerance the settings page and the chip depend on. Nothing here touches React or
         the DOM, and the loader ignores extra fields on a module object. */
      __test: {
        /* The page body itself, so a test can render the settings page against a fake
           `/status` answer and prove a section actually draws — the class of failure a
           source-text grep cannot see. */
        PageBody,
        ProviderRouteStrip,
        TierChip,
        normalizeTargets,
        providerKindForRoute,
        normalizeRouterPlusRoutingState,
        routerPlusRootCells,
        routerPlusChipReadable,
        routerPlusRoutingRows,
        routerPlusRoutingBody,
        routerPlusBadgeParts,
        parseMaxPriceInputs,
        toolsQuery,
        toolsConfigBody,
        normalizePresetTable,
        /* The other profile default, read from the same `/targets` answer: null when the
           Host predates it, which is the page's gate on offering the control at all. */
        normalizePrecisionTable,
        /* The settings rows the profile floor is drawn from, returned as elements so a
           non-`any` default is executed by the suite rather than only grepped for. */
        precisionDefaultControls,
        normalizePresetState,
        normalizeMounts,
        pinnedMounts,
        presetFromLegacyTier,
        /* The sidebar card's gates are the one place a Host version skew decides whether
           anything renders at all, so they are pinnable like the mount readers above. */
        normalizeUsageStatus,
        normalizeUsageRecent,
        normalizeSessionUsage,
        normalizeTurnUsage,
        sessionCostSummary,
        turnCostSummary,
        turnNumberOf,
        turnCostRow,
        pageChrome,
        controlUrl,
        controlBase: CONTROL_BASE,
        /* The chip's three facets are mostly view state, so the pieces a test can hold still
           are the payload readers, the badge text and the row lists they feed. */
        normalizePrecisionState,
        normalizePrecisionChoice,
        precisionFloorOf,
        precisionPostBody,
        precisionClearBody,
        precisionShortLabel,
        /* The provider facet's readers: a Host that predates the route answers the same
           empty list a Host with nothing to list does, so the readers are the difference
           between a degraded menu and a broken one. */
        normalizeProviderList,
        /* The listing read itself: a refusal has to read as "no answer" rather than as an
           empty endpoint list, since the pane keeps its rows on the one and replaces them on
           the other. */
        readProviderList,
        normalizeProviderState,
        normalizeProviderPin,
        providerPinForModel,
        baseModelId,
        pinnedProviderLabel,
        providerHint: providerRowHint,
        /* Ordering and search are decisions, not rendering: the pane's rows are these two
           functions applied to what the Host listed, so they are pinned directly. */
        sortProviderTags,
        /* An empty answer over rows already on screen is a failed read, not an empty model:
           the decision is one line and the whole outage behaviour hangs off it. */
        nextProviderList,
        providerMatchesQuery,
        providerPaneHint,
        normalizeProviderSort,
        providerSorts: PROVIDER_SORTS,
        /* Which facts that hint states, and the reader behind the preference: a page that
           offers five checkboxes has to answer the same defaults the chip renders with. */
        providerFacts: normalizeProviderFacts,
        providerFactsPayload: normalizeProviderFactsPayload,
        providerDefaults: DEFAULT_PROVIDER_FACTS,
        /* The page keeps its last good answer so a tab that misses the first poll still
           paints; the readers are pinned with the storage they tolerate, not through a
           render, because that is where a version skew would surface. */
        readCachedStatus,
        writeCachedStatus,
        readCachedFacts,
        writeCachedFacts,
        clearCachedFacts,
        readCachedBody,
        writeCachedBody,
        /* The tab strip's ids and the one key that remembers the open tab, so a render test
           can open a named panel without a browser tab to click. */
        settingsTabIds: SETTINGS_TAB_IDS,
        readCachedTab,
        writeCachedTab,
        /* The two money-presentation rules the Overview depends on: a real sub-cent amount
           never prints as $0.00, and a zero-cost bucket draws no bar. */
        usdHeadline,
        costBarWidth,
        storageKeys: { status: STORAGE_STATUS_KEY, facts: STORAGE_FACTS_KEY, tab: STORAGE_TAB_KEY },
        providerTiers: PROVIDER_TIERS,
        providerPrecisions: PROVIDER_PRECISIONS,
        chipBadgeParts,
        openRouterPresetSlug,
        chipBadgeLabel,
        chipFacetRows,
        /* The root pane and the pane ladder are the two-level menu's whole behaviour, so
           they are exported as plain data/decisions rather than pinned through a DOM. */
        chipRootCells,
        chipPaneAfterKey,
        chipPaneRoot: CHIP_PANE_ROOT,
        chipPanes: CHIP_PANES,
        precisionFloors: PRECISION_FLOORS,
        precisionWireLevels: PRECISION_WIRE_LEVELS,
        /* The server-tools facet and the settings tab: the payload reader, the cell
           text, the pane rows, the schema-driven parameter fields and the panel itself. */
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
        /* Both dictionaries, so a new key cannot land in one language only: the zh one
           must be real Chinese, and a key that is not registered renders its own name. */
        dictionaries: { en: en, zh: zh },
      },
      apply(ctx) {
        /* Dictionary registration is owned by the plugin context and disposed with it. */
        ctx.effect(
          () => ctx.locale.register(NS, { en: en, zh: zh }),
          'dsh-openrouter-plus: locale dictionaries',
        );

        /* The details dialog and the cost breakdown are mounted on `document.body`, outside
           this plugin's tree: a reload has to take their roots down or an overlay outlives
           the bundle that drew it. */
        ctx.effect(
          () => () => {
            usageDialogMount.destroy();
            sessionCostPopoverMount.destroy();
            turnCostPopoverMount.destroy();
          },
          'dsh-openrouter-plus: usage dialog root',
        );

        const t = ctx.locale.bind(NS);

        /*
        * One body, two seats. `seat` decides the chrome (see `pageChrome`), not the content:
        * the Settings page draws its own title and intro, the Plugins bundle page is framed by
        * the package's title, version and description.
        */
        function pageFor(seat) {
          return function OpenRouterPlusPage() {
            return h(PageBoundary, { t: t }, h(PageBody, { t: t, seat: seat }));
          };
        }

        /*
        * Its own Settings page rather than a card inside Models: the relay is operator
        * furniture (status, mounts, routes, traffic), and it polls the loopback listener
        * while open. `order: 12` lands it directly after Models, where a reader looking
        * for provider routing starts. The label is a thunk so a locale switch retitles
        * the nav row without re-registering.
        */
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: 'openrouter-plus', order: 12, label: () => t('nav') },
            pageFor('settings'),
          ),
        );

        /*
        * The same page on the bundle's own Plugins page (Plugins → Installed → OpenRouter
        * Plus, in the sidebar's plugin manager, not Settings → Built-in plugins, which only
        * lists component status). The profile lists this plugin as a bundle, so that card
        * exists whether or not we answer here — without this registration it shows the
        * package's title, rows, version, source and Uninstall, and nothing to configure.
        *
        * The seat is keyed by the BUNDLE's package name, `dsh-openrouter-plus` — not the row
        * id (`openrouter-plus`) the patch declares and not the locale namespace; a wrong key
        * fails silently by rendering nothing. The page draws its own title, icon and crumb,
        * and `view` is always `'page'` here (bundle configuration has no summary form), which
        * is why the seat cannot be told apart from the owner props and travels as our own
        * prop instead.
        *
        * Keep this seat `view: 'page'` and the body self-contained: the host-owned `form`
        * prop (a `ConfigPageForm` over the settings service) is unused here, because this
        * plugin's configuration lives on the relay's control API, not in a settings schema.
        */
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            { name: 'plugins.bundle.config', key: 'dsh-openrouter-plus' },
            pageFor('plugins'),
          ),
        );

        /*
         * The Models page dispatches `settings.models.provider-card` once per provider card,
         * keyed by the row's settings namespace. We answer only for `llm-pi-ai`, so the
         * strip appears on that family's rows and nowhere else; the seat itself is declared
         * by the Models section, which is mounted independently of our own page.
         */
        const targetsFeed = createTargetsFeed();

        function ProviderRouteExtension(ownerProps) {
          return h(
            StripBoundary,
            null,
            h(ProviderRouteStrip, Object.assign({}, ownerProps, { t: t, feed: targetsFeed })),
          );
        }

        ctx.slots.inject('settings.models.provider-card', () =>
          ctx.slots.register(
            { name: 'settings.models.provider-card', key: PI_AI_NS },
            ProviderRouteExtension,
          ),
        );

        /*
         * The sidebar foot, beside Settings: `sidebar.footer.action` is a free `list` seat,
         * so the registration carries an id of ours and no owner key. The card owns its own
         * poll, and draws nothing unless the Host enables the flag, the relay owns a socket,
         * and the payload carries a cost — on an older Host the footer is left untouched.
         */
        ctx.slots.inject('sidebar.footer.action', () =>
          ctx.slots.register(
            { name: 'sidebar.footer.action', id: 'openrouter-plus-usage', order: 0 },
            function OpenRouterPlusUsage(props) {
              return h(UsageBoundary, null, h(UsageCard, Object.assign({}, props, { t: t })));
            },
          ),
        );

        /*
         * Title-adjacent actions, right after the Agent Mode badge (order -10):
         * `<title> <mode> <cost>`. The chip reads the Session cost subtree (own bill
         * plus every subagent below it) and opens nothing; its hover text carries the
         * own/subagent split. A Host without the route simply draws no chip.
         */
        ctx.slots.inject('conversation.session.header.actions', () =>
          ctx.slots.register(
            { name: 'conversation.session.header.actions', id: 'openrouter-plus-session-cost', order: -5 },
            function OpenRouterPlusSessionCost(props) {
              return h(UsageBoundary, null, h(SessionCostChip, Object.assign({}, props, { t: t })));
            },
          ),
        );

        /*
         * The completed-Turn tail: a quiet cost line above the action row. Its turn
         * total sums every relayed model call whose finalized assistant message carried
         * usage, including intermediate tool-call steps, so a response with tools
         * shows its full bill rather than only the final call.
         */
        ctx.slots.inject('conversation.chat.turnTail', () =>
          ctx.slots.register(
            { name: 'conversation.chat.turnTail', id: 'openrouter-plus-turn-cost', order: 10 },
            function OpenRouterPlusTurnCost(props) {
              return h(UsageBoundary, null, h(TurnCostNotice, Object.assign({}, props, { t: t })));
            },
          ),
        );

        /*
         * The composer's right-hand control list, beside the model selector. `list` seats
         * are keyed by their occupant, so the registration carries an `id` of ours and no
         * owner key. `modelDirectories` belongs to the model-selection client plugin, so
         * the chip is registered inside `ctx.inject`: without that UI the plugin still
         * loads, and the chip simply never appears.
         */
        ctx.inject(['slots', 'modelDirectories'], (scope) => {
          const models = scope.modelDirectories;

          function ComposerTierExtension(ownerProps) {
            return h(
              ChipBoundary,
              null,
              h(
                TierChip,
                Object.assign({}, ownerProps, {
                  t: t,
                  feed: targetsFeed,
                  resolveDirectory: (targetSession) => {
                    try {
                      return models.directoryFor(targetSession);
                    } catch (error) {
                      /* An addressed subagent Session (or an unmounted one) has no
                         directory; the chip renders and the click explains itself. */
                      return null;
                    }
                  },
                }),
              ),
            );
          }

          scope.slots.inject('conversation.input.right', () =>
            scope.slots.register(
              { name: 'conversation.input.right', id: 'openrouter-plus-tier' },
              ComposerTierExtension,
            ),
          );
        });
      },
    };
  },
});
