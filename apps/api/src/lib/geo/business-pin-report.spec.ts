import {
  classifyPins,
  findingsCsv,
  findingsMarkdown,
  geocodeQuery,
  needsPin,
  storedPin,
  verdictCounts,
  type PinRow,
} from './business-pin-report';
import {
  geocodePermanent,
  geocodeUrl,
  secretToken,
  type Fetcher,
} from './mapbox-permanent-geocode';

/** MAP-3: the re-geocode report and its permanent-geocoding step. */

const row = (
  slug: string,
  address: Record<string, unknown>,
  extra: Partial<PinRow> = {},
): PinRow => ({
  id: `id-${slug}`,
  slug,
  status: 'active',
  type: 'restaurant',
  franchiseId: null,
  locationSource: null,
  updatedAt: new Date('2026-11-01T00:00:00Z'),
  address,
  ...extra,
});

const pune = (lat: number, lng: number) => ({
  street: 'Baner Rd',
  city: 'Pune',
  state: 'Maharashtra',
  postalCode: '411045',
  country: 'IN',
  coordinates: { lat, lng },
});

describe('classifyPins', () => {
  it('judges every row, worst first, outlets marked', () => {
    const findings = classifyPins([
      row('fine', pune(18.55912, 73.78644)),
      row('centre', pune(22.5, 79)),
      row('none', { ...pune(0, 0), coordinates: null }),
      row('delhi', pune(28.6139, 77.209), { franchiseId: 'fr-1' }),
      row('city', pune(18.52, 73.85)),
    ]);
    expect(findings.map((f) => [f.slug, f.verdict])).toEqual([
      ['none', 'missing'],
      ['centre', 'default'],
      ['delhi', 'pincode_mismatch'],
      ['city', 'coarse'],
      ['fine', 'ok'],
    ]);
    expect(findings.find((f) => f.slug === 'delhi').outlet).toBe(true);
    expect(needsPin(findings[4])).toBe(false);
  });

  it('three or more businesses on one pin is a copied default', () => {
    const p = pune(18.55912, 73.78644);
    const findings = classifyPins([
      row('a', p),
      row('b', p),
      row('c', p),
      row('d', pune(18.5601, 73.7801)),
    ]);
    expect(verdictCounts(findings)).toMatchObject({ shared: 3, ok: 1 });
  });

  it('reads string coordinates and refuses junk', () => {
    expect(storedPin({ coordinates: { lat: '18.5', lng: '73.8' } })).toEqual({
      lat: 18.5,
      lng: 73.8,
    });
    expect(storedPin({ coordinates: { lat: 'x', lng: 1 } })).toBeNull();
    expect(storedPin(null)).toBeNull();
  });
});

describe('applyVerdict', () => {
  const one = (r: PinRow) => classifyPins([r])[0];
  it('re-pins only clearly wrong pins, or vague ones nobody set', () => {
    expect(one(row('c', pune(22.5, 79))).apply).toBe('yes');
    expect(one(row('c', pune(22.5, 79), { locationSource: 'gps' })).apply).toBe(
      'yes',
    );
    expect(one(row('k', pune(18.52, 73.85))).apply).toBe('yes');
    expect(
      one(row('k', pune(18.52, 73.85), { locationSource: 'pin' })).apply,
    ).toBe('person_set');
    expect(one(row('f', pune(18.55912, 73.78644))).apply).toBe('ok');
  });

  it('never for a business that is leaving, abroad, or without an address', () => {
    expect(one(row('d', pune(22.5, 79), { status: 'deleted' })).apply).toBe(
      'not_active',
    );
    expect(
      one(row('u', { ...pune(0, 0), country: 'AE', coordinates: null })).apply,
    ).toBe('not_india');
    expect(one(row('n', { country: 'IN' })).apply).toBe('no_address');
  });

  it('a mall of outlets sharing a pin someone set is left alone', () => {
    const p = pune(18.55912, 73.78644);
    const set = { locationSource: 'search' };
    const findings = classifyPins([
      row('a', p, set),
      row('b', p, set),
      row('c', p, set),
    ]);
    expect(findings.map((f) => [f.verdict, f.apply])).toEqual([
      ['shared', 'person_set'],
      ['shared', 'person_set'],
      ['shared', 'person_set'],
    ]);
  });
});

describe('report files', () => {
  const findings = classifyPins([
    row('=evil', { ...pune(22.5, 79), city: 'Pune, "East"' }),
    row('fine', pune(18.55912, 73.78644)),
  ]);

  it('the CSV carries no name or street, and defuses formulas', () => {
    const csv = findingsCsv(findings);
    expect(csv.split('\n')[0]).toBe(
      'slug,status,type,outlet,verdict,source,city,state,pincode,lat,lng,apply',
    );
    expect(csv).not.toContain('Baner Rd');
    expect(csv).toContain(`'=evil`);
    expect(csv).toContain('"Pune, ""East"""');
  });

  it('the markdown lists counts and only the rows that need a pin', () => {
    const md = findingsMarkdown(findings, {
      database: 'pos_test',
      at: '2026-11-05T10:00:00Z',
    });
    expect(md).toContain('Database `pos_test`');
    expect(md).toContain('| `default` |');
    expect(md).toContain('## Needs a pin (1)');
    expect(md).not.toContain('| fine |');
    expect(md).not.toContain('Baner Rd');
  });

  it('the geocoder gets the address parts only', () => {
    expect(geocodeQuery(findings[1])).toBe(
      'Baner Rd, Pune, Maharashtra, 411045',
    );
    expect(geocodeQuery({ ...findings[1], city: '', pincode: '' })).toBeNull();
  });
});

describe('permanent geocoding', () => {
  const answer =
    (body: unknown, ok = true, status = 200): Fetcher =>
    () =>
      Promise.resolve({ ok, status, json: () => Promise.resolve(body) });
  const feature = (
    lng: number,
    lat: number,
    props: Record<string, unknown> = {},
  ) => ({
    features: [
      {
        geometry: { coordinates: [lng, lat] },
        properties: {
          feature_type: 'address',
          match_code: { confidence: 'high' },
          ...props,
        },
      },
    ],
  });
  const address = {
    query: 'Baner Rd, Pune, Maharashtra, 411045',
    pincode: '411045',
  };

  it('only an sk. token does permanent geocoding', () => {
    expect(secretToken('sk.abc')).toBe('sk.abc');
    expect(secretToken('pk.abc')).toBeNull();
    expect(secretToken(undefined)).toBeNull();
  });

  it('asks for permanent results with fixed keys and the address text only', () => {
    const url = new URL(geocodeUrl(address.query, 'sk.t'));
    expect([...url.searchParams.keys()].sort()).toEqual([
      'access_token',
      'autocomplete',
      'country',
      'language',
      'limit',
      'permanent',
      'q',
      'worldview',
    ]);
    expect(url.searchParams.get('permanent')).toBe('true');
    expect(url.searchParams.get('q')).toBe(address.query);
  });

  it('keeps a precise result inside the PIN’s states', async () => {
    const r = await geocodePermanent(
      answer(feature(73.7864, 18.5591)),
      'sk.t',
      address,
    );
    expect(r).toEqual({
      ok: true,
      hit: {
        lat: 18.5591,
        lng: 73.7864,
        kind: 'address',
        confidence: 'high',
        postcode: null,
      },
    });
  });

  it('refuses a vague, wrong-area, empty or failed answer', async () => {
    expect(
      await geocodePermanent(
        answer(feature(73.78, 18.55, { feature_type: 'region' })),
        'sk.t',
        address,
      ),
    ).toEqual({ ok: false, reason: 'imprecise' });
    expect(
      await geocodePermanent(
        answer(feature(73.78, 18.55, { match_code: { confidence: 'low' } })),
        'sk.t',
        address,
      ),
    ).toEqual({ ok: false, reason: 'imprecise' });
    expect(
      await geocodePermanent(answer(feature(77.209, 28.6139)), 'sk.t', address),
    ).toEqual({
      ok: false,
      reason: 'wrong_area',
    });
    expect(
      await geocodePermanent(answer({ features: [] }), 'sk.t', address),
    ).toEqual({
      ok: false,
      reason: 'no_result',
    });
    expect(
      await geocodePermanent(answer({}, false, 401), 'sk.t', address),
    ).toEqual({
      ok: false,
      reason: 'http_error',
      status: 401,
    });
  });
});
