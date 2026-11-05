import { findIndianState } from '@ocopus/domain/browser';
import { MAP_LANGUAGE, type LatLng } from './config';

/**
 * Mapbox Search Box (place search) and Geocoding v6 (reverse geocode) in the
 * browser with the public token (maps-plan §4, MAP-2). There is no secret
 * token yet, so nothing goes through our API.
 *
 * **Privacy (DPDP/GDPR, Mapbox is a sub-processor):** a request carries the
 * search text or a coordinate, a random session token, the language, the
 * country filter and a bias point (the business's own location). Never a
 * name, phone, email or account id: callers can't add parameters.
 *
 * **Cost:** suggest and retrieve share a session token, so one search (up to
 * 50 suggests, one retrieve, 2 min idle) bills as one Search Box session;
 * the session renews after a retrieve or when it goes idle. Reverse geocodes
 * are throttled and cached by rounded coordinates (`createReverseGeocoder`).
 */

const SEARCH_BOX = 'https://api.mapbox.com/search/searchbox/v1';
const GEOCODE_V6 = 'https://api.mapbox.com/search/geocode/v6';

/** Mapbox ends a session after 2 minutes idle; renew a little before. */
export const SESSION_IDLE_MS = 110_000;
/** Mapbox bills one session for up to 50 suggests. */
export const SESSION_MAX_SUGGESTS = 50;

/** Where a location came from (MAP-3 stores it). */
export type LocationSource = 'search' | 'gps' | 'pin' | 'typed';

/** An address split into our form's parts, all optional (the geocoder may not know). */
export interface GeocodedAddress {
  line1: string;
  landmark: string;
  area: string;
  city: string;
  state: string;
  pincode: string;
  /** ISO 3166-1 alpha-2, upper case (`IN`), or '' when unknown. */
  country: string;
}

export interface PlaceSuggestion {
  /** Mapbox's id, for `retrieve`. */
  id: string;
  name: string;
  /** The rest of the address ("Baner Rd, Pune, 411045, India"). */
  detail: string;
  kind: string;
}

export interface Place {
  /** Mapbox's id (MAP-3 may store it as `placeId`). */
  placeId: string | null;
  at: LatLng;
  name: string;
  /** One line for people and screen readers: "Hotel Sai, Baner Rd, Pune 411045". */
  label: string;
  address: GeocodedAddress;
}

export type Fetcher = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

export interface SearchBias {
  /** Results near here first (the business's pin, or its city). */
  proximity?: LatLng | null;
  /** ISO alpha-2 (`IN`): only places in that country. */
  country?: string | null;
}

/** A random UUID v4 (Mapbox's session token); `crypto.randomUUID` where it exists. */
export function sessionToken(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * One billed search session: the same token for every suggest and the one
 * retrieve, then a new one. Also renewed when idle (Mapbox would start a new
 * session anyway) or after 50 suggests.
 */
export class SearchSession {
  #token = sessionToken();
  #last = 0;
  #suggests = 0;
  constructor(private readonly now: () => number = Date.now) {}

  /** The token for the next suggest. */
  forSuggest(): string {
    const t = this.now();
    if (this.#expired(t)) this.renew();
    this.#last = t;
    this.#suggests += 1;
    return this.#token;
  }

  /** Mapbox would bill the next suggest as a new session anyway. */
  #expired(t: number): boolean {
    const idle = this.#last > 0 && t - this.#last > SESSION_IDLE_MS;
    return idle || this.#suggests >= SESSION_MAX_SUGGESTS;
  }

  /** The token for the retrieve that closes this session. */
  forRetrieve(): string {
    const token = this.#token;
    this.renew();
    return token;
  }

  renew(): void {
    this.#token = sessionToken();
    this.#last = 0;
    this.#suggests = 0;
  }
}

const round = (n: number, places: number) => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

const ll = (at: LatLng) => `${round(at.lng, 5)},${round(at.lat, 5)}`;

function query(params: Record<string, string | number | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== null && v !== undefined && v !== '') p.set(k, String(v));
  return p.toString();
}

async function getJson(fetcher: Fetcher, url: string, signal?: AbortSignal): Promise<unknown> {
  const res = await fetcher(url, { signal });
  if (!res.ok) throw new Error(`mapbox ${res.status}`);
  return res.json();
}

// ── Mapbox response shapes (only what we read) ───────────────────────────

interface ContextPart {
  name?: string;
  address_number?: string;
  street_name?: string;
  region_code?: string;
  country_code?: string;
}
type Context = Partial<
  Record<
    | 'country'
    | 'region'
    | 'postcode'
    | 'district'
    | 'place'
    | 'locality'
    | 'neighborhood'
    | 'street'
    | 'address',
    ContextPart
  >
>;
interface FeatureProps {
  mapbox_id?: string;
  name?: string;
  name_preferred?: string;
  feature_type?: string;
  address?: string;
  full_address?: string;
  place_formatted?: string;
  context?: Context;
}
interface Feature {
  geometry?: { coordinates?: [number, number] };
  properties?: FeatureProps;
}

const text = (v: string | undefined | null) => (v ?? '').trim();

/** Mapbox's state name as the one in our list ("Jammu and Kashmir" → "Jammu & Kashmir"). */
export function normaliseState(name: string, country: string): string {
  const raw = text(name);
  if (!raw || country !== 'IN') return raw;
  const found =
    findIndianState(raw) ?? findIndianState(raw.replace(/\band\b/gi, '&').replace(/\s+/g, ' '));
  if (found) return found.name;
  if (/^(nct of )?delhi$/i.test(raw) || /national capital territory/i.test(raw)) return 'Delhi';
  return raw;
}

/** The street part: the parsed address, the street, or an address feature's own name. */
function streetOf(props: FeatureProps, c: Context): string {
  const own = props.feature_type === 'address' ? text(props.name) : '';
  return text(c.address?.name) || text(c.street?.name) || own;
}

/** Line 1: a POI's unit ("Showroom No. 1A") before its street unless the street already starts with it. */
function line1Of(props: FeatureProps, street: string): string {
  const unit = text(props.address);
  if (props.feature_type !== 'poi' || !unit) return street;
  if (street.startsWith(unit)) return street;
  return street ? `${unit}, ${street}` : unit;
}

/** The city (else the district) and the nearest named area that isn't the city. */
function cityAndArea(c: Context): { city: string; area: string } {
  const city = text(c.place?.name) || text(c.district?.name);
  const area = [text(c.neighborhood?.name), text(c.locality?.name)].find((a) => a && a !== city);
  return { city, area: area ?? '' };
}

/** A Mapbox feature's context as our address parts (a POI's own name is the landmark). */
export function addressOf(props: FeatureProps): GeocodedAddress {
  const c = props.context ?? {};
  const country = text(c.country?.country_code).toUpperCase();
  const { city, area } = cityAndArea(c);
  return {
    line1: titleIfLower(line1Of(props, streetOf(props, c))),
    landmark: props.feature_type === 'poi' ? text(props.name) : '',
    area,
    city,
    state: normaliseState(text(c.region?.name), country),
    pincode: text(c.postcode?.name).replace(/\s/g, ''),
    country,
  };
}

/** Mapbox sometimes lowercases a parsed street ("sai empire baner rd"); keep a typed one as is. */
function titleIfLower(s: string): string {
  if (!s || s !== s.toLowerCase()) return s;
  return s.replace(/\b\p{L}/gu, (ch) => ch.toUpperCase());
}

/** "Hotel Sai, Baner Rd, Baner, Pune 411045": the place in one line. */
export function placeLine(address: GeocodedAddress, name = ''): string {
  const cityPin = [address.city, address.pincode].filter(Boolean).join(' ');
  const parts = [name || address.landmark, address.line1, address.area, cityPin]
    .map(text)
    .filter(Boolean);
  // Drop a part already inside an earlier one ("Baner Rd" after "… Baner Rd").
  const out: string[] = [];
  for (const p of parts)
    if (!out.some((o) => o.toLowerCase().includes(p.toLowerCase()))) out.push(p);
  return out.join(', ');
}

const validPoint = (c: [number, number] | undefined): c is [number, number] =>
  !!c && Number.isFinite(c[0]) && Number.isFinite(c[1]);

function toPlace(f: Feature, fallbackId: string | null = null): Place | null {
  const coords = f.geometry?.coordinates;
  const props = f.properties ?? {};
  if (!validPoint(coords)) return null;
  const address = addressOf(props);
  const name = props.feature_type === 'poi' ? text(props.name) : '';
  return {
    placeId: props.mapbox_id ?? fallbackId,
    at: { lat: round(coords[1], 6), lng: round(coords[0], 6) },
    name,
    label: placeLine(address, name) || text(props.full_address) || text(props.name),
    address,
  };
}

export interface PlaceClient {
  suggest(q: string, bias: SearchBias, signal?: AbortSignal): Promise<PlaceSuggestion[]>;
  retrieve(id: string, signal?: AbortSignal): Promise<Place | null>;
  reverse(at: LatLng, signal?: AbortSignal): Promise<Place | null>;
}

export interface PlaceClientOptions {
  token: string;
  language?: string;
  limit?: number;
  fetcher?: Fetcher;
  session?: SearchSession;
}

/** The browser client for search and reverse geocode (public token only). */
export function createPlaceClient(o: PlaceClientOptions): PlaceClient {
  const fetcher: Fetcher =
    o.fetcher ?? ((url, init) => fetch(url, { ...init, credentials: 'omit' }));
  const language = o.language ?? MAP_LANGUAGE;
  const session = o.session ?? new SearchSession();
  return {
    async suggest(q, bias, signal) {
      const country = text(bias.country).toLowerCase();
      const url = `${SEARCH_BOX}/suggest?${query({
        q: q.trim().slice(0, 256),
        access_token: o.token,
        session_token: session.forSuggest(),
        language,
        limit: o.limit ?? 6,
        country: country || null,
        proximity: bias.proximity ? ll(bias.proximity) : null,
        types: 'poi,address,street,neighborhood,locality,place,postcode',
      })}`;
      const body = (await getJson(fetcher, url, signal)) as {
        suggestions?: Array<FeatureProps & { mapbox_id?: string }>;
      };
      return (body.suggestions ?? [])
        .filter((s) => s.mapbox_id && s.name)
        .map((s) => ({
          id: s.mapbox_id!,
          name: text(s.name),
          detail: text(
            s.full_address && s.full_address !== s.name
              ? s.full_address.replace(`${s.name}, `, '')
              : s.place_formatted,
          ),
          kind: s.feature_type ?? '',
        }));
    },
    async retrieve(id, signal) {
      const url = `${SEARCH_BOX}/retrieve/${encodeURIComponent(id)}?${query({
        access_token: o.token,
        session_token: session.forRetrieve(),
        language,
      })}`;
      const body = (await getJson(fetcher, url, signal)) as { features?: Feature[] };
      const f = body.features?.[0];
      return f ? toPlace(f, id) : null;
    },
    async reverse(at, signal) {
      const url = `${GEOCODE_V6}/reverse?${query({
        longitude: round(at.lng, 5),
        latitude: round(at.lat, 5),
        access_token: o.token,
        language,
        worldview: 'in',
        limit: 1,
      })}`;
      const body = (await getJson(fetcher, url, signal)) as { features?: Feature[] };
      const f = body.features?.[0];
      return f ? toPlace(f) : null;
    },
  };
}

/** Coordinates rounded to 4 places (about 11 m): one reverse geocode per spot. */
export const reverseKey = (at: LatLng) => `${round(at.lat, 4)},${round(at.lng, 4)}`;

export interface ReverseGeocoder {
  /** The address near `at`, or null (none, failed, or superseded by a newer call). */
  lookup(at: LatLng): Promise<Place | null>;
  cancel(): void;
}

/**
 * Reverse geocode with a cache (in memory, this page only: Mapbox's
 * temporary geocoding results aren't stored) and a throttle: at most one
 * request per `minGapMs`, and a newer spot cancels the one in flight.
 */
export function createReverseGeocoder(
  client: Pick<PlaceClient, 'reverse'>,
  {
    minGapMs = 1_000,
    max = 100,
    now = Date.now,
  }: { minGapMs?: number; max?: number; now?: () => number } = {},
): ReverseGeocoder {
  const cache = new Map<string, Place | null>();
  let inFlight: AbortController | null = null;
  let last = Number.NEGATIVE_INFINITY;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Ends the throttle wait early (a newer lookup or a cancel): its caller then gets null. */
  let wake: (() => void) | null = null;

  const cancel = () => {
    inFlight?.abort();
    inFlight = null;
    if (timer) clearTimeout(timer);
    timer = null;
    generation += 1;
    wake?.();
    wake = null;
  };

  return {
    cancel,
    async lookup(at) {
      const key = reverseKey(at);
      if (cache.has(key)) {
        cancel();
        return cache.get(key) ?? null;
      }
      cancel();
      const mine = generation;
      const wait = Math.max(0, last + minGapMs - now());
      if (wait > 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
          timer = setTimeout(resolve, wait);
        });
        timer = null;
        wake = null;
      }
      if (mine !== generation) return null;
      const ctrl = new AbortController();
      inFlight = ctrl;
      last = now();
      try {
        const place = await client.reverse(at, ctrl.signal);
        if (mine !== generation) return null;
        cache.set(key, place);
        if (cache.size > max) cache.delete(cache.keys().next().value!);
        return place;
      } catch {
        return null;
      } finally {
        if (inFlight === ctrl) inFlight = null;
      }
    },
  };
}
