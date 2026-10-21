import {
  BUSINESS_TYPES,
  PLAN_SLUGS,
  USER_ROLES,
  isProductEvent,
  productEventProps,
  redactFreeText,
} from '@ocopus/domain/browser';
import { exceptionList, isErrorHint } from './errors';

/**
 * The last word on what leaves a device for product analytics (PostHog plan
 * §1.4): the full SDK's `before_send` and the lite transport both run every
 * event through `sanitizeEvent`, after the consent gate has already let it
 * through. Pure, so the rules are unit-tested.
 *
 * - Only catalog events and the few SDK events we use (`$pageview`,
 *   `$identify`, `$groupidentify`, `$set`, `$exception`); anything else is
 *   dropped, so turning on an SDK feature by mistake sends nothing.
 * - Properties are an allowlist: the SDK's technical fields, the catalog
 *   event's declared properties (checked by `productEventProps`) and `role`.
 *   A page title, an undeclared property or the SDK's `$session_entry_*` /
 *   `$initial_*` copies of the URL never pass.
 * - Every URL is rebuilt from the route template (`/[business]/[slug]/pos`):
 *   no ids, slugs, table codes, tokens, query or hash. A referrer is its
 *   origin, or the previous route template on our own origin.
 * - Person properties are `platform`, `distribution` and `locale` only; group
 *   properties `business_type` and `plan_tier` only.
 * - `$exception` messages go through `redactFreeText`; stack frame URLs lose
 *   their query and hash, and a frame that isn't a script (an inline script
 *   on a page URL) keeps only the origin. The gate's error hint (`__error`)
 *   becomes the `$exception_list` here (PR 4).
 * - `$snapshot` (session replay, PR 4) keeps its rrweb events, but every page
 *   URL in them (the meta event's `href`, the SDK's `$url_changed` /
 *   `$pageview` markers) is rebuilt from the route template, and console,
 *   network and JSON-LD records are dropped.
 * - Offline (the API unreachable) every event is dropped, never queued.
 */

/** The shape of an event as the SDK's `before_send` and the lite transport hold it. */
export interface CaptureLike {
  event: string;
  properties: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
  timestamp?: unknown;
  uuid?: string;
}

export interface SanitizeContext {
  /** False while the device can't reach the API: drop. */
  readonly online: () => boolean;
  /** The page origin (`https://app.example.in`, `https://localhost`). */
  readonly origin: string;
  /** The current route template, used when an event carries none. */
  readonly route?: () => string | null;
}

/**
 * Hints the gate stamps on an event at the moment it happened (an event may
 * be sent a little later, after the SDK loads); consumed here, never sent.
 */
export const ROUTE_HINT = '__route';
export const PREVIOUS_ROUTE_HINT = '__prev';

/** SDK events we send ourselves; everything else from the SDK is dropped. */
const SDK_EVENTS = new Set([
  '$pageview',
  '$identify',
  '$groupidentify',
  '$set',
  '$exception',
  '$snapshot',
]);

/** The SDK's technical properties that carry nothing about the person or the page. */
const SDK_PROPS = new Set([
  'token',
  'distinct_id',
  '$device_id',
  '$user_id',
  '$anon_distinct_id',
  '$session_id',
  '$window_id',
  '$pageview_id',
  '$insert_id',
  '$time',
  '$lib',
  '$lib_version',
  '$sdk_dist_channel',
  '$browser',
  '$browser_version',
  '$browser_language',
  '$browser_language_prefix',
  '$os',
  '$os_version',
  '$device',
  '$device_type',
  '$timezone',
  '$timezone_offset',
  '$raw_user_agent',
  '$screen_height',
  '$screen_width',
  '$viewport_height',
  '$viewport_width',
  '$is_identified',
  '$process_person_profile',
  // PostHog's cookieless server hash mode (guest pages, PR 5): `true` only.
  '$cookieless_mode',
  '$configured_session_timeout_ms',
  '$lib_rate_limit_remaining_tokens',
  '$event_time_override_provided',
  '$event_time_override_system_time',
  '$exception_level',
]);

const ROLES = new Set<string>(Object.values(USER_ROLES));
const BUSINESS_TYPE_VALUES = new Set<string>(Object.values(BUSINESS_TYPES));

/** Person properties a device may set, each with its check. */
const PERSON_PROPS: Readonly<Record<string, (v: unknown) => boolean>> = {
  platform: (v) =>
    typeof v === 'string' &&
    ['web', 'pwa', 'tauri', 'capacitor-android', 'capacitor-ios', 'spa'].includes(v),
  distribution: (v) => typeof v === 'string' && ['web', 'play', 'appstore', 'sideload'].includes(v),
  locale: (v) => typeof v === 'string' && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(v),
};

/** Group properties of the `business` group. */
const GROUP_PROPS: Readonly<Record<string, (v: unknown) => boolean>> = {
  business_type: (v) => typeof v === 'string' && BUSINESS_TYPE_VALUES.has(v),
  plan_tier: (v) => typeof v === 'string' && PLAN_SLUGS.includes(v),
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function pick(
  raw: unknown,
  allowed: Readonly<Record<string, (v: unknown) => boolean>>,
): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, ok] of Object.entries(allowed)) if (ok(raw[key])) out[key] = raw[key];
  return Object.keys(out).length ? out : undefined;
}

/**
 * A SvelteKit route id as a URL path: `/(protected)/[business]/[slug]/pos`
 * → `/[business]/[slug]/pos`. Route groups go; parameter names stay (they
 * name what was there, never its value). Anything that isn't a route id
 * (a real path) becomes `/`.
 */
export function routeTemplate(routeId: string | null | undefined): string {
  if (!routeId || !routeId.startsWith('/')) return '/';
  const parts = routeId.split('/').filter((p) => p && !/^\(.*\)$/.test(p));
  for (const p of parts) {
    // A route id segment is a literal word or a [param]; nothing else passes.
    if (!/^(?:\[{1,2}(?:\.\.\.)?[a-zA-Z_][\w]*(?:=\w+)?\]{1,2}|[a-z0-9][a-z0-9._-]*)$/.test(p)) {
      return '/';
    }
  }
  return `/${parts.join('/')}`;
}

function originOf(url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * A stack frame URL without its query and hash (chunk names stay). A frame
 * that isn't a script file (an inline script or `eval` on the page's own
 * URL, which may hold a slug or a token) keeps only its origin.
 */
function frameUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const bare = v.replace(/[?#].*$/, '').slice(0, 300);
  if (/\.(?:m?js|cjs|ts|svelte)$/.test(bare)) return bare;
  return originOf(bare) ?? '[inline]';
}

/** The rrweb record types replay may send: full/incremental snapshots, meta, custom. */
const RRWEB_META = 4;
const RRWEB_CUSTOM = 5;
const RRWEB_KEEP = new Set([0, 1, 2, 3, RRWEB_META, RRWEB_CUSTOM]);
/** The SDK's custom replay markers we keep (with their URL rebuilt). */
const REPLAY_URL_TAGS = new Set(['$url_changed', '$pageview']);
const REPLAY_TAGS = new Set([
  ...REPLAY_URL_TAGS,
  '$session_options',
  'sessionIdle',
  'sessionNoLongerIdle',
  '$posthog_config',
]);

/**
 * `$snapshot_data` with every page URL rebuilt from the route template;
 * console / network plugin records, JSON-LD and unknown custom events go.
 * A compressed record (`cv`) is a full snapshot or mutation already masked
 * and blocked by the recorder; it passes as it is.
 */
function scrubSnapshot(data: unknown, url: string): unknown[] | undefined {
  if (!Array.isArray(data)) return undefined;
  const out: unknown[] = [];
  for (const rec of data) {
    if (!isRecord(rec) || typeof rec.type !== 'number' || !RRWEB_KEEP.has(rec.type)) continue;
    if (rec.type === RRWEB_META) {
      out.push({ ...rec, data: { ...(isRecord(rec.data) ? rec.data : {}), href: url } });
    } else if (rec.type === RRWEB_CUSTOM) {
      const d = isRecord(rec.data) ? rec.data : null;
      if (!d || typeof d.tag !== 'string' || !REPLAY_TAGS.has(d.tag)) continue;
      if (REPLAY_URL_TAGS.has(d.tag)) {
        out.push({ ...rec, data: { tag: d.tag, payload: { href: url } } });
      } else out.push(rec);
    } else out.push(rec);
  }
  return out;
}

function scrubException(list: unknown): unknown[] | undefined {
  if (!Array.isArray(list)) return undefined;
  return list
    .slice(0, 5)
    .filter(isRecord)
    .map((e) => {
      const out: Record<string, unknown> = {
        type: typeof e.type === 'string' ? e.type.slice(0, 100) : 'Error',
        value: redactFreeText(typeof e.value === 'string' ? e.value : '').slice(0, 500),
      };
      if (isRecord(e.mechanism)) {
        out.mechanism = {
          handled: e.mechanism.handled === true,
          synthetic: e.mechanism.synthetic === true,
          type: typeof e.mechanism.type === 'string' ? e.mechanism.type.slice(0, 50) : 'generic',
        };
      }
      const st = isRecord(e.stacktrace) ? e.stacktrace : null;
      if (st && Array.isArray(st.frames)) {
        out.stacktrace = {
          type: st.type === 'raw' ? 'raw' : 'resolved',
          frames: st.frames
            .slice(-50)
            .filter(isRecord)
            .map((f) => ({
              ...(frameUrl(f.filename) !== undefined && { filename: frameUrl(f.filename) }),
              ...(frameUrl(f.abs_path) !== undefined && { abs_path: frameUrl(f.abs_path) }),
              ...(typeof f.function === 'string' && { function: f.function.slice(0, 100) }),
              ...(typeof f.lineno === 'number' && { lineno: f.lineno }),
              ...(typeof f.colno === 'number' && { colno: f.colno }),
              ...(typeof f.in_app === 'boolean' && { in_app: f.in_app }),
              ...(typeof f.platform === 'string' && { platform: f.platform.slice(0, 30) }),
            })),
        };
      }
      return out;
    });
}

/** The event as it may leave the device, or null to drop it. */
export function sanitizeEvent<T extends CaptureLike>(input: T, ctx: SanitizeContext): T | null {
  if (!ctx.online()) return null;
  const name = input.event;
  const catalog = isProductEvent(name);
  if (!catalog && !SDK_EVENTS.has(name)) return null;
  const raw = isRecord(input.properties) ? input.properties : {};
  const properties: Record<string, unknown> = {};

  if (name === '$snapshot') {
    // Replay: the recorder's technical fields and the scrubbed records only.
    for (const key of Object.keys(raw)) if (SDK_PROPS.has(key)) properties[key] = raw[key];
    const hinted = typeof raw[ROUTE_HINT] === 'string' ? (raw[ROUTE_HINT] as string) : null;
    const t = routeTemplate(hinted ?? ctx.route?.() ?? null);
    const records = scrubSnapshot(raw.$snapshot_data, `${ctx.origin}${t}`);
    if (!records?.length) return null;
    properties.$snapshot_data = records;
    if (typeof raw.$snapshot_bytes === 'number') properties.$snapshot_bytes = raw.$snapshot_bytes;
    if (typeof raw.$snapshot_source === 'string')
      properties.$snapshot_source = raw.$snapshot_source;
    const out = { ...input, properties } as T;
    delete out.$set;
    delete out.$set_once;
    return out;
  }

  for (const key of Object.keys(raw)) if (SDK_PROPS.has(key)) properties[key] = raw[key];
  for (const key of ['distinct_id', '$device_id', '$user_id', '$anon_distinct_id', '$session_id']) {
    if (key in properties && typeof properties[key] !== 'string') delete properties[key];
  }
  if ('$cookieless_mode' in properties && properties.$cookieless_mode !== true) {
    delete properties.$cookieless_mode;
  }

  // URLs: the route template, on this page's origin.
  const hinted = typeof raw[ROUTE_HINT] === 'string' ? (raw[ROUTE_HINT] as string) : null;
  const template = routeTemplate(hinted ?? ctx.route?.() ?? null);
  properties.$current_url = `${ctx.origin}${template === '/' ? '/' : template}`;
  properties.$pathname = template;
  try {
    properties.$host = new URL(ctx.origin).host;
  } catch {
    // An unusual origin: no host.
  }
  const prev =
    typeof raw[PREVIOUS_ROUTE_HINT] === 'string' ? (raw[PREVIOUS_ROUTE_HINT] as string) : null;
  const refOrigin = originOf(raw.$referrer);
  if (prev) {
    properties.$referrer = `${ctx.origin}${routeTemplate(prev)}`;
    properties.$referring_domain = properties.$host;
  } else if (refOrigin) {
    properties.$referrer = refOrigin === ctx.origin ? ctx.origin : refOrigin;
    properties.$referring_domain = new URL(refOrigin).host;
  }

  // Who and where: the business group by id only.
  if (isRecord(raw.$groups) && typeof raw.$groups.business === 'string') {
    properties.$groups = { business: raw.$groups.business };
  }
  if (typeof raw.role === 'string' && ROLES.has(raw.role)) properties.role = raw.role;

  if (catalog) {
    Object.assign(properties, productEventProps(name, raw) ?? {});
  } else if (name === '$groupidentify') {
    if (raw.$group_type !== 'business' || typeof raw.$group_key !== 'string') return null;
    properties.$group_type = 'business';
    properties.$group_key = raw.$group_key;
    const set = pick(raw.$group_set, GROUP_PROPS);
    if (set) properties.$group_set = set;
  } else if (name === '$exception') {
    const list = scrubException(
      isErrorHint(raw.__error) ? exceptionList(raw.__error) : raw.$exception_list,
    );
    if (!list?.length) return null;
    properties.$exception_list = list;
  }

  const propSet = pick(raw.$set, PERSON_PROPS);
  if (propSet) properties.$set = propSet;
  const out = { ...input, properties } as T;
  const set = pick(input.$set, PERSON_PROPS);
  if (set) out.$set = set;
  else delete out.$set;
  delete out.$set_once;
  return out;
}
