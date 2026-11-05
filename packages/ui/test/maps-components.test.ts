import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SESSION_IDLE_MS,
  SearchSession,
  addressOf,
  createPlaceClient,
  createReverseGeocoder,
  normaliseState,
  placeLine,
  type Place,
  type PlaceClient,
  type ReverseGeocoder,
} from '../src/maps/geocode';
import { emptyAddress, prefill, shapeAddress } from '../src/maps/location';
import { RECENT_MAX, memoryRecentStore, readRecent, rememberRecent } from '../src/maps/recent';
import PlaceSearch from '../src/maps/PlaceSearch.svelte';
import PinPicker from '../src/maps/PinPicker.svelte';
import StaticMap from '../src/maps/StaticMap.svelte';
import LocationFieldHarness from './fixtures/LocationFieldHarness.svelte';
import PrimitivesHarness from './fixtures/PrimitivesHarness.svelte';
import { FakeMap, resetFakes } from './fixtures/fake-mapbox';
import { expectAccessible } from './axe';

vi.mock('../src/maps/engine', async () => {
  const { fakeMapbox } = await import('./fixtures/fake-mapbox');
  return { loadMapbox: vi.fn(async () => fakeMapbox()) };
});

const TOKEN = 'pk.eyJ1IjoibHVuYSJ9.abc-DEF_123';
const PUNE = { lat: 18.5204, lng: 73.8567 };

// Trimmed from real Search Box / Geocoding v6 answers (Baner, Pune).
const RETRIEVED_POI = {
  name: 'Hotel Neelayam',
  mapbox_id: 'poi.1',
  feature_type: 'poi',
  address: 'Showroom No. 1A',
  context: {
    country: { name: 'India', country_code: 'IN' },
    postcode: { name: '411021' },
    place: { name: 'Pune' },
    locality: { name: 'Baner' },
    address: { name: 'Showroom No. 1A, Sai Empire, Baner Rd' },
  },
};
const REVERSE_ADDRESS = {
  name: 'Gopal Hari Deshmukh Marg 45',
  feature_type: 'address',
  context: {
    address: { name: 'Gopal Hari Deshmukh Marg 45', address_number: '45' },
    street: { name: 'Gopal Hari Deshmukh Marg' },
    neighborhood: { name: 'Baner Gaon' },
    postcode: { name: '411045' },
    locality: { name: 'Baner' },
    place: { name: 'Pune' },
    region: { name: 'Maharashtra', region_code: 'MH' },
    country: { name: 'India', country_code: 'IN' },
  },
};

const place = (over: Partial<Place> = {}): Place => ({
  placeId: 'poi.1',
  at: { lat: 18.5597, lng: 73.79 },
  name: 'Hotel Neelayam',
  label: 'Hotel Neelayam, Showroom No. 1A, Sai Empire, Baner Rd, Baner, Pune 411021',
  address: { ...addressOf(RETRIEVED_POI), state: '' },
  ...over,
});

function fakeClient(over: Partial<PlaceClient> = {}): PlaceClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    suggest: vi.fn(async (q: string) => {
      calls.push(`suggest:${q}`);
      return [
        {
          id: 'poi.1',
          name: 'Hotel Neelayam',
          detail: 'Baner Rd, Pune, 411021, India',
          kind: 'poi',
        },
        { id: 'str.1', name: 'Baner Road', detail: 'Pune, 411045, India', kind: 'street' },
      ];
    }),
    retrieve: vi.fn(async (id: string) => {
      calls.push(`retrieve:${id}`);
      return place();
    }),
    reverse: vi.fn(async () => null),
    ...over,
  };
}

function fakeGeocoder(
  result: Place | null,
): ReverseGeocoder & { lookup: ReturnType<typeof vi.fn> } {
  return { lookup: vi.fn(async () => result), cancel: vi.fn() };
}

const reversePlace = (): Place => ({
  placeId: null,
  at: { lat: 18.559, lng: 73.7868 },
  name: '',
  label: 'Gopal Hari Deshmukh Marg 45, Baner Gaon, Pune 411045',
  address: addressOf(REVERSE_ADDRESS),
});

beforeEach(() => {
  resetFakes();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('geocode (MAP-2)', () => {
  it('splits a POI into landmark + line 1 and a reverse hit into our parts', () => {
    expect(addressOf(RETRIEVED_POI)).toMatchObject({
      landmark: 'Hotel Neelayam',
      line1: 'Showroom No. 1A, Sai Empire, Baner Rd',
      area: 'Baner',
      city: 'Pune',
      pincode: '411021',
      country: 'IN',
    });
    expect(addressOf(REVERSE_ADDRESS)).toEqual({
      line1: 'Gopal Hari Deshmukh Marg 45',
      landmark: '',
      area: 'Baner Gaon',
      city: 'Pune',
      state: 'Maharashtra',
      pincode: '411045',
      country: 'IN',
    });
  });

  it('names states as our list does', () => {
    expect(normaliseState('Jammu and Kashmir', 'IN')).toBe('Jammu & Kashmir');
    expect(normaliseState('National Capital Territory of Delhi', 'IN')).toBe('Delhi');
    expect(normaliseState('maharashtra', 'IN')).toBe('Maharashtra');
    expect(normaliseState('Dubai', 'AE')).toBe('Dubai');
  });

  it('writes the place in one line without repeating itself', () => {
    expect(
      placeLine(
        {
          ...emptyAddress(),
          line1: 'Baner Rd',
          area: 'Baner',
          city: 'Pune',
          pincode: '411045',
          country: 'IN',
        },
        'Hotel Sai',
      ),
    ).toBe('Hotel Sai, Baner Rd, Pune 411045');
  });

  it('bills one session per search: same token for suggests and the retrieve, then a new one', () => {
    let t = 0;
    const s = new SearchSession(() => t);
    const a = s.forSuggest();
    t += 1000;
    expect(s.forSuggest()).toBe(a);
    expect(s.forRetrieve()).toBe(a);
    const b = s.forSuggest();
    expect(b).not.toBe(a);
    t += SESSION_IDLE_MS + 1;
    expect(s.forSuggest()).not.toBe(b);
  });

  it('sends only the text, the session, the language and the bias (no identity)', async () => {
    const urls: string[] = [];
    const fetcher = vi.fn(async (url: string) => {
      urls.push(url);
      return new Response(
        JSON.stringify(
          url.includes('/suggest')
            ? {
                suggestions: [
                  {
                    mapbox_id: 'poi.1',
                    name: 'Hotel Neelayam',
                    full_address: 'Hotel Neelayam, Baner Rd, Pune',
                  },
                ],
              }
            : {
                features: [
                  { geometry: { coordinates: [73.79, 18.5597] }, properties: { ...RETRIEVED_POI } },
                ],
              },
        ),
      );
    });
    const client = createPlaceClient({ token: TOKEN, fetcher });
    const found = await client.suggest('hotel  ', { country: 'IN', proximity: PUNE });
    expect(found).toEqual([
      { id: 'poi.1', name: 'Hotel Neelayam', detail: 'Baner Rd, Pune', kind: '' },
    ]);
    const got = await client.retrieve('poi.1');
    expect(got?.at).toEqual({ lat: 18.5597, lng: 73.79 });
    await client.reverse(PUNE);

    const [suggest, retrieve, reverse] = urls.map((u) => new URL(u));
    expect(suggest!.pathname).toBe('/search/searchbox/v1/suggest');
    expect([...suggest!.searchParams.keys()].sort()).toEqual(
      [
        'access_token',
        'country',
        'language',
        'limit',
        'proximity',
        'q',
        'session_token',
        'types',
      ].sort(),
    );
    expect(suggest!.searchParams.get('q')).toBe('hotel');
    expect(suggest!.searchParams.get('country')).toBe('in');
    expect(suggest!.searchParams.get('proximity')).toBe('73.8567,18.5204');
    expect(retrieve!.pathname).toBe('/search/searchbox/v1/retrieve/poi.1');
    expect(retrieve!.searchParams.get('session_token')).toBe(
      suggest!.searchParams.get('session_token'),
    );
    expect(reverse!.pathname).toBe('/search/geocode/v6/reverse');
    expect([...reverse!.searchParams.keys()].sort()).toEqual(
      ['access_token', 'language', 'latitude', 'limit', 'longitude', 'worldview'].sort(),
    );
    for (const u of urls) expect(new URL(u).origin).toBe('https://api.mapbox.com');
  });

  it('caches reverse geocodes by rounded point and throttles them', async () => {
    vi.useFakeTimers();
    try {
      let now = 0;
      const reverse = vi.fn(async () => reversePlace());
      const g = createReverseGeocoder({ reverse }, { minGapMs: 1000, now: () => now });
      expect(await g.lookup(PUNE)).not.toBeNull();
      // ~1 m away: the same rounded point, no new request.
      await g.lookup({ lat: PUNE.lat + 0.00001, lng: PUNE.lng });
      expect(reverse).toHaveBeenCalledTimes(1);
      // A new spot right away waits out the gap; a newer one supersedes it.
      const first = g.lookup({ lat: 18.6, lng: 73.9 });
      const second = g.lookup({ lat: 18.7, lng: 73.9 });
      now = 1000;
      await vi.advanceTimersByTimeAsync(1000);
      expect(await first).toBeNull();
      expect(await second).not.toBeNull();
      expect(reverse).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('recent places', () => {
  it('keeps the newest first, without duplicates, capped', () => {
    const store = memoryRecentStore();
    for (let i = 0; i < RECENT_MAX + 2; i++)
      rememberRecent(store, { placeId: `p${i}`, label: `Place ${i}`, at: PUNE });
    rememberRecent(store, { placeId: 'p3', label: 'Place 3', at: PUNE });
    const list = readRecent(store);
    expect(list).toHaveLength(RECENT_MAX);
    expect(list[0]!.label).toBe('Place 3');
    expect(new Set(list.map((r) => r.placeId)).size).toBe(RECENT_MAX);
  });

  it('ignores broken data, and keeps nothing without a store', () => {
    expect(readRecent({ read: () => '{nope', write: () => {}, clear: () => {} })).toEqual([]);
    expect(rememberRecent(null, { placeId: 'p', label: 'P', at: PUNE })).toEqual([]);
  });
});

describe('prefill rules', () => {
  const incoming = {
    ...emptyAddress(),
    line1: 'GHD Marg 45',
    area: 'Baner',
    city: 'Pune',
    state: 'Maharashtra',
    pincode: '411045',
  };

  it('a search pick takes every known part', () => {
    const r = prefill({ ...emptyAddress(), line1: 'Shop 4' }, incoming, {}, 'replace');
    expect(r.fields.line1).toBe('GHD Marg 45');
    expect(r.changed).toContain('state');
  });

  it('a pin move never overwrites what the person typed', () => {
    const first = prefill(emptyAddress(), incoming, {}, 'replace');
    const typed = { ...first.fields, line1: 'Shop 4, GHD Marg' };
    const moved = { ...incoming, line1: 'Baner Rd', pincode: '411021' };
    const r = prefill(typed, moved, first.auto, 'refresh');
    expect(r.fields.line1).toBe('Shop 4, GHD Marg');
    expect(r.fields.pincode).toBe('411021');
  });

  it('more detail for the same spot fills only the gaps', () => {
    const r = prefill(
      { ...emptyAddress(), line1: 'Showroom 1A', city: 'Pune' },
      incoming,
      {},
      'fill-empty',
    );
    expect(r.fields.line1).toBe('Showroom 1A');
    expect(r.fields.state).toBe('Maharashtra');
  });

  it('a hidden area joins line 1', () => {
    expect(
      shapeAddress({ ...incoming, landmark: 'Hotel', country: 'IN' }, [
        'line1',
        'city',
        'state',
        'pincode',
      ]),
    ).toMatchObject({
      line1: 'GHD Marg 45, Baner',
      area: '',
      landmark: '',
    });
  });
});

describe('PlaceSearch', () => {
  it('is a labelled combobox that searches after the minimum, debounced, and picks with the keyboard', async () => {
    const user = userEvent.setup();
    const client = fakeClient();
    const onPick = vi.fn();
    render(PlaceSearch, { client, onPick, debounceMs: 300, bias: { country: 'IN' } });
    const box = screen.getByRole('combobox', { name: 'Search for a place or address' });
    expect(box).toHaveAttribute('aria-expanded', 'false');
    await user.type(box, 'ho');
    expect(client.suggest).not.toHaveBeenCalled();
    await user.type(box, 'tel');
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    // Typed as one burst: one request for the final text.
    expect(client.calls).toEqual(['suggest:hotel']);
    expect(box).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/2 places found/)).toBeInTheDocument();
    await expectAccessible();

    await user.keyboard('{ArrowDown}{ArrowDown}');
    const second = screen.getAllByRole('option')[1]!;
    expect(box).toHaveAttribute('aria-activedescendant', second.id);
    expect(second).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowUp}{Enter}');
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(client.calls.at(-1)).toBe('retrieve:poi.1');
    expect(box).toHaveValue(place().label);
    expect(box).toHaveAttribute('aria-expanded', 'false');
  });

  it('cancels the request in flight when the text changes', async () => {
    const signals: AbortSignal[] = [];
    const client = fakeClient({
      suggest: vi.fn((_q: string, _b: unknown, signal?: AbortSignal) => {
        signals.push(signal!);
        return new Promise<never>(() => {});
      }),
    });
    const user = userEvent.setup();
    render(PlaceSearch, { client, onPick: vi.fn(), debounceMs: 0 });
    const box = screen.getByRole('combobox');
    await user.type(box, 'bane');
    await waitFor(() => expect(signals.length).toBeGreaterThan(0));
    await user.type(box, 'r');
    await waitFor(() => expect(signals.length).toBeGreaterThan(1));
    expect(signals[0]!.aborted).toBe(true);
    expect(signals.at(-1)!.aborted).toBe(false);
  });

  it('says so when search fails, and shows recent picks on focus', async () => {
    const recent = memoryRecentStore([{ placeId: 'p1', label: 'Baner Rd, Pune 411045', at: PUNE }]);
    const client = fakeClient({ suggest: vi.fn(async () => Promise.reject(new Error('500'))) });
    const onPick = vi.fn();
    const user = userEvent.setup();
    render(PlaceSearch, { client, onPick, debounceMs: 0, recent });
    const box = screen.getByRole('combobox');
    await user.click(box);
    expect(screen.getByRole('listbox', { name: 'Recent' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Baner Rd, Pune 411045/ })).toBeInTheDocument();
    await user.type(box, 'hotel');
    expect(
      await screen.findAllByText('Search isn’t working right now. Type the address below.'),
    ).not.toHaveLength(0);
    await user.clear(box);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ placeId: 'p1', at: PUNE }));
  });
});

describe('PinPicker', () => {
  it('reverse geocodes where the map settles and announces it', async () => {
    const geocoder = fakeGeocoder(reversePlace());
    const onSettle = vi.fn();
    const onAddress = vi.fn();
    render(PinPicker, {
      token: TOKEN,
      center: PUNE,
      label: 'Outlet location',
      geocoder,
      onSettle,
      onAddress,
    });
    await waitFor(() => expect(FakeMap.instances).toHaveLength(1));
    const map = FakeMap.instances[0]!;
    expect(map.options).toMatchObject({ worldview: 'IN', keyboard: true });
    map.fire('load');
    await waitFor(() =>
      expect(onSettle).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'initial', at: PUNE }),
      ),
    );
    // Shown and announced (live region), and the map's own description.
    const near = await screen.findAllByText(
      'Near Gopal Hari Deshmukh Marg 45, Baner Gaon, Pune 411045',
    );
    expect(near.map((el) => el.getAttribute('aria-live'))).toContain('polite');
    expect(near.map((el) => el.id)).toContain(map.canvas.getAttribute('aria-describedby'));
    expect(onAddress).toHaveBeenLastCalledWith({ place: expect.anything(), moved: false });

    map.pan({ lat: 18.559, lng: 73.7868 });
    await waitFor(() =>
      expect(onSettle).toHaveBeenLastCalledWith({
        at: { lat: 18.559, lng: 73.7868 },
        source: 'pin',
        accuracyM: null,
      }),
    );
    await waitFor(() =>
      expect(onAddress).toHaveBeenLastCalledWith({ place: expect.anything(), moved: true }),
    );
    expect(map.canvas.getAttribute('aria-describedby')).toBeTruthy();
    await expectAccessible();
  });

  it('jumps to the device with its accuracy circle', async () => {
    const locate = vi.fn(async () => ({
      ok: true as const,
      lat: 18.56,
      lng: 73.79,
      accuracy: 42.4,
    }));
    const onSettle = vi.fn();
    render(PinPicker, {
      token: TOKEN,
      center: PUNE,
      label: 'Outlet',
      geocoder: fakeGeocoder(null),
      locate,
      onSettle,
    });
    await waitFor(() => expect(FakeMap.instances).toHaveLength(1));
    FakeMap.instances[0]!.fire('load');
    await fireEvent.click(await screen.findByRole('button', { name: 'Use my location' }));
    await waitFor(() =>
      expect(onSettle).toHaveBeenLastCalledWith({
        at: { lat: 18.56, lng: 73.79 },
        source: 'gps',
        accuracyM: 42,
      }),
    );
    expect(screen.getByText('Accurate to about 42 m')).toBeInTheDocument();
    await waitFor(() =>
      expect([...FakeMap.instances[0]!.layers.values()].some((l) => l.type === 'fill')).toBe(true),
    );
  });

  it('shows a clear blocked state when location permission is denied', async () => {
    const locate = vi.fn(async () => ({ ok: false as const, reason: 'denied' as const }));
    render(PinPicker, {
      token: TOKEN,
      center: PUNE,
      label: 'Outlet',
      geocoder: fakeGeocoder(null),
      locate,
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Use my location' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Location is blocked for this site');
    await expectAccessible();
  });
});

describe('StaticMap', () => {
  it('uses the address as the alt text, and never draws below zoom 12', async () => {
    const { container, rerender } = render(StaticMap, {
      token: TOKEN,
      center: PUNE,
      zoom: 16,
      address: 'Baner Rd, Pune 411045',
    });
    // jsdom has no layout: give the box a size.
    Object.defineProperty(container.querySelector('[data-static-map]')!, 'clientWidth', {
      value: 600,
    });
    await expectAccessible();
    await rerender({ zoom: 10 });
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('img', { name: 'Map of Baner Rd, Pune 411045' })).toBeInTheDocument();
    await expectAccessible();
  });
});

describe('map primitives', () => {
  it('draw zones and routes in the middle slot, with text equivalents and a named marker button', async () => {
    const onMarker = vi.fn();
    render(PrimitivesHarness, { onMarker });
    await waitFor(() => expect(FakeMap.instances).toHaveLength(1));
    const map = FakeMap.instances[0]!;
    map.fire('load');
    await waitFor(() => expect(map.layers.size).toBe(4));
    expect([...map.layers.values()].every((l) => l.slot === 'middle')).toBe(true);
    expect(map.sources.size).toBe(2);
    expect(screen.getByText('Delivery zone, up to 3 km')).toHaveClass('sr-only');
    expect(screen.getByText(/Route from the outlet/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Outlet' }));
    expect(onMarker).toHaveBeenCalled();
    expect(screen.getByText('Rider')).toHaveClass('sr-only');
    // MAP-5: a live dot pings (motion-safe only), and our colours ignore the night light.
    expect(document.querySelector('[class*="animate-ping"]')).not.toBeNull();
    const paints = [...map.layers.values()].map((l) => (l as { paint?: Record<string, unknown> }).paint ?? {});
    expect(paints.every((p) => p['line-emissive-strength'] === 1 || p['fill-emissive-strength'] === 1)).toBe(true);
    await expectAccessible();
  });
});

describe('LocationField', () => {
  it('search → pin → prefilled, editable fields, with the source and place id', async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(LocationFieldHarness, {
      token: TOKEN,
      client: fakeClient(),
      geocoder: fakeGeocoder(reversePlace()),
      onValue,
    });
    expect(screen.getByText(/No pin yet/)).toBeInTheDocument();
    await user.type(screen.getByRole('combobox', { name: 'Find the address' }), 'hotel');
    await user.click(await screen.findByRole('option', { name: /Hotel Neelayam/ }));
    await waitFor(() => expect(screen.getByLabelText('Landmark')).toHaveValue('Hotel Neelayam'));
    expect(screen.getByLabelText('House, building and street')).toHaveValue(
      'Showroom No. 1A, Sai Empire, Baner Rd',
    );
    expect(screen.getByLabelText('Pincode')).toHaveValue('411021');
    expect(onValue).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: 'search',
        placeId: 'poi.1',
        at: { lat: 18.5597, lng: 73.79 },
      }),
    );

    // The map opens on the pick; the reverse geocode fills only the gaps (state).
    await waitFor(() => expect(FakeMap.instances).toHaveLength(1));
    FakeMap.instances[0]!.fire('load');
    await waitFor(() =>
      expect(onValue).toHaveBeenLastCalledWith(
        expect.objectContaining({ address: expect.objectContaining({ state: 'Maharashtra' }) }),
      ),
    );
    expect(screen.getByLabelText('Pincode')).toHaveValue('411021');

    // Typed over, then the pin moves: the typed line stays.
    const line1 = screen.getByLabelText('House, building and street');
    await user.clear(line1);
    await user.type(line1, 'Shop 4');
    FakeMap.instances[0]!.pan({ lat: 18.559, lng: 73.7868 });
    await waitFor(() =>
      expect(onValue).toHaveBeenLastCalledWith(
        expect.objectContaining({ source: 'pin', placeId: null }),
      ),
    );
    await waitFor(() => expect(screen.getByLabelText('Pincode')).toHaveValue('411045'));
    expect(line1).toHaveValue('Shop 4');
    expect(screen.getByText(/We filled in the address from the map/)).toBeInTheDocument();
    await expectAccessible();

    await user.click(screen.getByRole('button', { name: 'Confirm this spot' }));
    expect(screen.getByRole('button', { name: 'Move the pin' })).toBeInTheDocument();
    expect(screen.getByText('Pin set')).toBeInTheDocument();
    await expectAccessible();
  });

  it('without a token is the typed form with the fallback map, and shows errors', async () => {
    render(LocationFieldHarness, { errors: { pincode: 'Enter a 6-digit pincode' } });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByText('Fallback map')).toBeInTheDocument();
    expect(screen.getByLabelText('Pincode')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Pincode')).toHaveAccessibleDescription('Enter a 6-digit pincode');
    await expectAccessible();
  });

  it('shows only the parts asked for', () => {
    render(LocationFieldHarness, { fields: ['line1', 'city', 'state', 'pincode'] });
    expect(screen.queryByLabelText('Landmark')).toBeNull();
    expect(screen.queryByLabelText('Area or locality')).toBeNull();
    expect(screen.getByLabelText('City')).toBeInTheDocument();
  });
});
