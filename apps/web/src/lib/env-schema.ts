import { BRAND } from '@ocopus/brand';
import { z } from 'zod/mini';

/**
 * Environment schema (PRD 00 `FND-FR-101`), validated at server start
 * (`hooks.server.ts` `init`). Every variable is documented in `.env.example`.
 * Pure functions so the rules are unit-tested; the `$env` readers live in
 * `env.ts` and `server/env.ts`.
 *
 * `zod/mini` (perf plan §2.6.3): `env.ts` parses the public half in the
 * browser on every route, so this is in the JS loaded before first render;
 * mini's functional API keeps that ~25 KB gz smaller than classic zod.
 */

const trimmed = () => z.string().check(z.trim());
/** A trimmed string that may be empty, run through `fn`, and checked. */
const text = <T>(fn: (v: string) => T) => z.pipe(trimmed(), z.transform(fn));

/** A share between 0 and 1 (empty: `fallback`). */
const sampleRate = (fallback: number) =>
  text((v) => (v === '' ? fallback : Number(v))).check(
    z.refine((v) => Number.isFinite(v) && v >= 0 && v <= 1, {
      message: 'must be a number between 0 and 1',
    }),
  );

const optionalUrl = text((v) => v.replace(/\/+$/, '')).check(
  z.refine((v) => v === '' || /^https?:\/\/[^/]+$/.test(v), {
    message: 'must be an origin like https://api.example.com (no path), or empty',
  }),
);

export const publicEnvSchema = z.object({
  /** API origin for browser calls. Empty = same origin (the Vite dev proxy, or a reverse proxy). */
  PUBLIC_API_BASE: z._default(optionalUrl, ''),
  /** Product name in titles, the wordmark and the PWA manifest. Default: `BRAND.name` (Luna). */
  PUBLIC_APP_NAME: z._default(trimmed().check(z.minLength(1)), BRAND.name),
  PUBLIC_SUPPORT_EMAIL: z._default(z.union([z.literal(''), z.email()]), ''),
  /**
   * The API's public origin, for the payment webhook URLs shown in Settings ›
   * Payment gateways (PRD 16 SET-FR-19). Empty: PUBLIC_API_BASE, else the
   * page origin in development; in production no URL is shown without one.
   */
  PUBLIC_BACKEND_URL: z._default(optionalUrl, ''),
  /**
   * The marketing site's origin (`apps/marketing`). `/terms` and `/privacy`
   * on this app 308 there (MKT-WEB-1). Empty: `http://localhost:4321` (the
   * marketing dev server) in development, `DEFAULT_MARKETING_URL` otherwise;
   * a fallback origin only ever gets a temporary 307 (a cached 308 to a
   * domain we may not own couldn't be undone).
   */
  PUBLIC_MARKETING_URL: z._default(optionalUrl, ''),
  /**
   * The guest domain (PR D1, domains-plan §3; placeholder
   * `https://luna.menu`): table QR ordering, online ordering and tracking.
   * On this host the web server serves only the guest pages, at short paths
   * (`/t/<code>`, `/<slug>`, `/<slug>/<table>`, `/track/<token>`), and
   * forwards their `/api` calls to the API itself (`$lib/server/guest-proxy`).
   * Must match the API's `GUEST_ORIGIN`. Empty: one origin serves
   * everything, exactly as before.
   */
  PUBLIC_GUEST_ORIGIN: z._default(optionalUrl, ''),
  /**
   * The staff app's public origin (e.g. `https://app.luna.com`), for guest
   * links the app shows when no guest origin is set and for the guest host's
   * own links back to the app. Empty: the page's origin.
   */
  PUBLIC_APP_ORIGIN: z._default(optionalUrl, ''),
  /**
   * Map tiles for the delivery pin (PRD 06 ONL-FR-65), a Leaflet URL template.
   * Defaults to OpenStreetMap's public tiles: fine for dev, not for heavy
   * commercial traffic; point it at a paid host (MapTiler, Stadia, Protomaps)
   * before scaling. Config only.
   */
  PUBLIC_MAP_TILE_URL: z._default(
    z.pipe(
      trimmed().check(
        z.refine((v) => v === '' || /^https:\/\/.+\{z\}.+\{x\}.+\{y\}/.test(v), {
          message: 'must be an https tile URL template with {z}, {x} and {y}',
        }),
      ),
      z.transform((v) => v || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'),
    ),
    'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  ),
  /**
   * Our Cloudinary cloud name (read-layer-brief §7.2, READ-01). Images from
   * this cloud are delivered at the size each screen shows (thumb, tile,
   * hero, logo presets with `f_auto,q_auto`, 1x/2x) instead of the stored
   * original. Must match the API's `CLOUDINARY_CLOUD_NAME`. Empty: every
   * image is shown as stored (correct, just heavier).
   */
  PUBLIC_CLOUDINARY_CLOUD_NAME: z._default(
    trimmed().check(
      z.refine((v) => v === '' || /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(v), {
        message: 'must be a Cloudinary cloud name (letters, digits, - and _), or empty',
      }),
    ),
    '',
  ),
  /**
   * Offer the retail business type in onboarding and the business type
   * switch. `on` (default since RX-41) or `off`, the kill switch. A rollout
   * switch only: the API accepts every type either way, and businesses
   * that are already retail keep working with it off.
   */
  PUBLIC_LAUNCH_RETAIL: z._default(z.enum(['on', 'off']), 'on'),
  /**
   * The offline grant verification keys pinned into the app builds
   * (OFF-02c, offline-write-brief §6.3): comma-separated `kid:x`, where `x`
   * is the base64url raw Ed25519 public key `GET /devices/grant-keys`
   * publishes (the API's `OFFLINE_GRANT_SIGNING_KEY` public half, plus the
   * next key a release ahead of a rotation). Set: only these keys verify a
   * grant. Empty (development, staging): the keys the API publishes over
   * TLS are used.
   */
  PUBLIC_OFFLINE_GRANT_KEYS: z._default(
    z.pipe(
      text((v) =>
        v
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean),
      ).check(
        z.refine((list) => list.every((k) => /^[A-Za-z0-9._-]{1,64}:[A-Za-z0-9_-]{43}$/.test(k)), {
          message:
            'must be comma-separated kid:x pairs (x = base64url Ed25519 public key), or empty',
        }),
      ),
      z.transform((list) =>
        list.map((k) => {
          const [kid, x] = k.split(':') as [string, string];
          return { kid, kty: 'OKP' as const, crv: 'Ed25519' as const, alg: 'EdDSA' as const, x };
        }),
      ),
    ),
    [],
  ),
  /**
   * Product analytics (PostHog plan PR 3): the PostHog project key
   * (`phc_…`). Empty (default): off, nothing is ever loaded or sent. Set:
   * still only with the person's analytics consent.
   */
  PUBLIC_POSTHOG_KEY: z._default(
    trimmed().check(
      z.refine((v) => v === '' || /^phc_[A-Za-z0-9_-]{8,}$/.test(v), {
        message: 'must be a PostHog project key (phc_…), or empty',
      }),
    ),
    '',
  ),
  /**
   * Where the browser sends product analytics. Empty: this app's own
   * `/ingest` (the server forwards it to `POSTHOG_INGEST_UPSTREAM`; web
   * build only). The app builds (`build:spa`) need an absolute https origin
   * (`https://eu.i.posthog.com`), and `build-spa.mjs` refuses a key without one.
   */
  PUBLIC_POSTHOG_HOST: z._default(
    text((v) => v.replace(/\/+$/, '')).check(
      z.refine((v) => v === '' || /^https:\/\/[^/]+$/.test(v), {
        message: 'must be an https origin like https://eu.i.posthog.com (no path), or empty',
      }),
    ),
    '',
  ),
  /**
   * PostHog's own app (links from the SDK, e.g. a replay), needed whenever
   * `PUBLIC_POSTHOG_HOST` is a proxy (`/ingest`, a managed proxy such as
   * `https://p.example.in`). Default PostHog Cloud EU.
   */
  PUBLIC_POSTHOG_UI_HOST: z._default(
    text((v) => v.replace(/\/+$/, '') || 'https://eu.posthog.com').check(
      z.refine((v) => /^https:\/\/[^/]+$/.test(v), {
        message: 'must be an https origin like https://eu.posthog.com (no path)',
      }),
    ),
    'https://eu.posthog.com',
  ),
  /**
   * Session replay (PostHog plan PR 4): the share of consented staff tabs on
   * the web, the PWA and the Windows app that are recorded (0–1, default
   * 0.1), decided before the recorder is downloaded. The Android app never
   * records unless the `replay_android` flag is on for that person or
   * business (then every session): there is no Android rate.
   */
  PUBLIC_POSTHOG_REPLAY_SAMPLE: z._default(sampleRate(0.1), 0.1),
  /** The same for guest pages after the guest allows it (PR 5; default 0.05). */
  PUBLIC_POSTHOG_GUEST_REPLAY_SAMPLE: z._default(sampleRate(0.05), 0.05),
  /** Attribution shown on the map, required by the tile host's terms. */
  PUBLIC_MAP_TILE_ATTRIBUTION: z._default(
    text((v) => v || '© OpenStreetMap contributors'),
    '© OpenStreetMap contributors',
  ),
  /**
   * Mapbox (maps-plan, MAP-1): a **public** `pk.` token, URL-restricted to
   * our origins in the Mapbox account. Set: maps draw with Mapbox (GL JS
   * where a surface has moved, Mapbox raster tiles in the Leaflet ones), and
   * OpenStreetMap's public tiles are never used. Empty (dev, tests, offline):
   * the Leaflet maps on `PUBLIC_MAP_TILE_URL`. A secret `sk.` token is
   * refused: it must never reach a browser.
   */
  PUBLIC_MAPBOX_TOKEN: z._default(
    trimmed().check(
      z.refine((v) => v === '' || /^pk\.[\w-]+\.[\w-]+$/.test(v), {
        message: 'must be a public Mapbox token (pk.…) or empty; never the secret sk. token',
      }),
    ),
    '',
  ),
  /** A Mapbox style URL (`mapbox://styles/<user>/<id>`); empty: Mapbox Standard. */
  PUBLIC_MAPBOX_STYLE: z._default(
    trimmed().check(
      z.refine((v) => v === '' || /^(mapbox:\/\/styles\/|https:\/\/)/.test(v), {
        message: 'must be a mapbox://styles/… or https URL, or empty',
      }),
    ),
    '',
  ),
});

export const serverEnvSchema = z.object({
  /**
   * API origin for server-side (SSR) calls. Required when PUBLIC_API_BASE is
   * empty in production, because the server can't call itself through a
   * browser proxy.
   */
  API_ORIGIN: z._default(optionalUrl, ''),
  /**
   * Android App Links (native-apps-brief §4.3, NAT-03): the staff app's
   * applicationId, served in `/.well-known/assetlinks.json` so links on this
   * domain open the app. Empty: an empty statement list (no app claimed).
   * Not confirmed yet (NAT-01 / D-N19); it must match
   * `apps/mobile/app-identity.properties`.
   */
  ANDROID_APP_LINKS_PACKAGE: z._default(
    trimmed().check(
      z.refine((v) => v === '' || /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(v), {
        message: 'must be an Android applicationId like com.example.app, or empty',
      }),
    ),
    '',
  ),
  /**
   * SHA-256 fingerprints of the certificates that sign the app, comma-
   * separated (`AA:BB:…`, 32 bytes each): the Play App Signing key from Play
   * Console, plus the upload or debug key to test sideloaded builds.
   */
  ANDROID_APP_LINKS_SHA256: z._default(
    text((v) =>
      v
        .split(',')
        .map((f) => f.trim().toUpperCase())
        .filter(Boolean),
    ).check(
      z.refine((list) => list.every((f) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f)), {
        message: 'must be comma-separated SHA-256 fingerprints like AA:BB:…:FF (32 bytes)',
      }),
    ),
    [],
  ),
  /**
   * PR D1: `on` makes the app host answer guest page URLs (`/order/…`,
   * `/order-online/…`, `/t/…`, `/privacy/<slug>`) with a 301 to the same
   * page on `PUBLIC_GUEST_ORIGIN`. Leave `off` (default) until the guest
   * domain's DNS and TLS are live; old links work on both hosts either way.
   */
  GUEST_REDIRECT: z._default(z.enum(['on', 'off']), 'off'),
  /**
   * The PostHog capture origin `/ingest` forwards to (PostHog plan §1.8).
   * Default: PostHog Cloud EU.
   */
  POSTHOG_INGEST_UPSTREAM: z._default(
    text((v) => v.replace(/\/+$/, '') || 'https://eu.i.posthog.com').check(
      z.refine((v) => /^https:\/\/[^/]+$/.test(v), {
        message: 'must be an https origin like https://eu.i.posthog.com (no path)',
      }),
    ),
    'https://eu.i.posthog.com',
  ),
  /**
   * `off`: this server doesn't answer `/ingest` (an edge proxy in front of it
   * does). Default `on`, which only matters while `PUBLIC_POSTHOG_KEY` is set.
   */
  POSTHOG_INGEST_PROXY: z._default(z.enum(['on', 'off']), 'on'),
});

/** The `/ingest` upstream when this server forwards it, else null (no key, or `off`). */
export function ingestUpstream(publicEnv: PublicEnv, serverEnv: ServerEnv): string | null {
  if (!publicEnv.PUBLIC_POSTHOG_KEY || serverEnv.POSTHOG_INGEST_PROXY === 'off') return null;
  return serverEnv.POSTHOG_INGEST_UPSTREAM;
}

export type PublicEnv = z.infer<typeof publicEnvSchema>;
export type ServerEnv = z.infer<typeof serverEnvSchema>;

/** Mock flags must never reach a production build (FND-FR-101). */
export const FORBIDDEN_IN_PRODUCTION = ['PUBLIC_AGENT_MOCK', 'PUBLIC_API_MOCK', 'PUBLIC_MOCK_API'];

export function parsePublicEnv(raw: Record<string, string | undefined>): PublicEnv {
  return publicEnvSchema.parse(raw);
}

export function parseServerEnv(raw: Record<string, string | undefined>): ServerEnv {
  return serverEnvSchema.parse(raw);
}

/** The origin SSR uses for API calls. */
export function resolveServerApiOrigin(
  publicEnv: PublicEnv,
  serverEnv: ServerEnv,
  dev: boolean,
): string {
  if (serverEnv.API_ORIGIN) return serverEnv.API_ORIGIN;
  if (publicEnv.PUBLIC_API_BASE) return publicEnv.PUBLIC_API_BASE;
  if (dev) return 'http://localhost:3000';
  throw new Error('Set API_ORIGIN (or PUBLIC_API_BASE) so the server can reach the API.');
}

/**
 * Used when PUBLIC_MARKETING_URL is empty outside dev: the brand's site,
 * `BRAND.siteUrl` in `packages/brand` (still the placeholder origin until the
 * domain is chosen, TODO(domain)).
 */
export const DEFAULT_MARKETING_URL = BRAND.siteUrl;
export const DEV_MARKETING_URL = 'http://localhost:4321';

/** The marketing origin the legal pages redirect to (MKT-WEB-1). */
export function resolveMarketingUrl(publicEnv: PublicEnv, dev: boolean): string {
  if (publicEnv.PUBLIC_MARKETING_URL) return publicEnv.PUBLIC_MARKETING_URL;
  return dev ? DEV_MARKETING_URL : DEFAULT_MARKETING_URL;
}

/** Validate everything at boot; throws with every problem listed. */
export function validateEnv(
  raw: Record<string, string | undefined>,
  options: { production: boolean; dev: boolean },
): {
  publicEnv: PublicEnv;
  serverEnv: ServerEnv;
  apiOrigin: string;
  marketingUrl: string;
  /** PUBLIC_MARKETING_URL was set: the legal redirects may be permanent. */
  marketingUrlSet: boolean;
} {
  if (options.production) {
    const mocks = FORBIDDEN_IN_PRODUCTION.filter(
      (key) => raw[key] !== undefined && raw[key] !== '',
    );
    if (mocks.length)
      throw new Error(`Mock flags are not allowed in production: ${mocks.join(', ')}`);
  }
  const publicEnv = parsePublicEnv(raw);
  const serverEnv = parseServerEnv(raw);
  return {
    publicEnv,
    serverEnv,
    apiOrigin: resolveServerApiOrigin(publicEnv, serverEnv, options.dev),
    marketingUrl: resolveMarketingUrl(publicEnv, options.dev),
    marketingUrlSet: !!publicEnv.PUBLIC_MARKETING_URL,
  };
}
