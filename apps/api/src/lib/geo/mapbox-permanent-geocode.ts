import { checkBusinessPin } from '@ocopus/domain';

/**
 * MAP-3: Mapbox Geocoding v6 **permanent** forward geocoding, for the
 * re-geocode script's `--apply` only. Permanent results may be stored
 * (temporary ones may not), and permanent geocoding needs a secret `sk.`
 * token on an account with a card on file: `MAPBOX_SECRET_TOKEN`, read by
 * the script and nothing else. Nothing in the running API calls this.
 *
 * Mapbox is a sub-processor: the request carries the address text (street,
 * city, state, PIN) and fixed parameters only, never a business name,
 * phone, email or id.
 */
export const MAPBOX_GEOCODE_V6 =
  'https://api.mapbox.com/search/geocode/v6/forward';

/** The place kinds precise enough to pin an outlet on. */
const PRECISE_TYPES = new Set([
  'address',
  'street',
  'neighborhood',
  'locality',
  'postcode',
]);

export type Fetcher = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

export interface GeocodeHit {
  lat: number;
  lng: number;
  /** Mapbox's `feature_type`: address, street, postcode, … */
  kind: string;
  confidence: string | null;
  postcode: string | null;
}

export type GeocodeOutcome =
  | { ok: true; hit: GeocodeHit }
  | {
      ok: false;
      reason: 'no_result' | 'imprecise' | 'wrong_area' | 'http_error';
      status?: number;
    };

/** A secret token, or null: a public `pk.` token can't do permanent geocoding. */
export function secretToken(v: string | undefined): string | null {
  const t = (v ?? '').trim();
  return t.startsWith('sk.') ? t : null;
}

/** The request URL: the address text and fixed keys only. */
export function geocodeUrl(query: string, token: string): string {
  const params = new URLSearchParams({
    q: query.slice(0, 256),
    country: 'in',
    limit: '1',
    permanent: 'true',
    worldview: 'in',
    language: 'en',
    autocomplete: 'false',
    access_token: token,
  });
  return `${MAPBOX_GEOCODE_V6}?${params.toString()}`;
}

interface V6Feature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    feature_type?: string;
    match_code?: { confidence?: string };
    context?: { postcode?: { name?: string } };
  };
}

function firstHit(body: unknown): GeocodeHit | null {
  const f: V6Feature =
    (body as { features?: V6Feature[] })?.features?.[0] ?? {};
  const [lng, lat] = f.geometry?.coordinates ?? [];
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  return { lat, lng, ...hitProperties(f.properties ?? {}) };
}

function hitProperties(
  p: NonNullable<V6Feature['properties']>,
): Pick<GeocodeHit, 'kind' | 'confidence' | 'postcode'> {
  return {
    kind: p.feature_type ?? 'unknown',
    confidence: p.match_code?.confidence ?? null,
    postcode: p.context?.postcode?.name ?? null,
  };
}

/** The place kinds and confidence good enough to pin an outlet on. */
const isPrecise = (hit: GeocodeHit): boolean =>
  PRECISE_TYPES.has(hit.kind) && hit.confidence !== 'low';

/**
 * Geocode one address and judge the result: precise enough, not low
 * confidence, and inside the states of the address's own PIN code.
 */
export async function geocodePermanent(
  fetcher: Fetcher,
  token: string,
  address: { query: string; pincode: string },
): Promise<GeocodeOutcome> {
  const res = await fetcher(geocodeUrl(address.query, token));
  if (!res.ok) return { ok: false, reason: 'http_error', status: res.status };
  const hit = firstHit(await res.json());
  if (!hit) return { ok: false, reason: 'no_result' };
  if (!isPrecise(hit)) return { ok: false, reason: 'imprecise' };
  const verdict = checkBusinessPin({
    point: hit,
    country: 'IN',
    pincode: address.pincode,
  });
  if (verdict !== 'ok' && verdict !== 'coarse')
    return { ok: false, reason: 'wrong_area' };
  return { ok: true, hit };
}
