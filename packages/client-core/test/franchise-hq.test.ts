import { describe, expect, it } from 'vitest';
import {
  createMemberInvite,
  createStaffClient,
  fetchHqActivity,
  hqAdminKeys,
  isBrandFounder,
  verifyHqActivity,
  fetchBrands,
  fetchHqCompare,
  fetchHqStock,
  hqKeys,
  hqPeriodFrom,
  hqStockByFrom,
  ownedOutletCandidates,
  parseBrandHome,
  parseBrandList,
  parseBrandOutlets,
  parseCreatedBrand,
  queryKeys,
  readClassOf,
  type BusinessSummary,
} from '../src';

/**
 * RX-38 Brand HQ client: the brand views parsed from the franchise routes
 * without response DTOs, the HQ report calls, and the rules the screens
 * rely on (drafts first, owner-only outlet counts, no outlet id ever sent,
 * HQ figures never persisted).
 */

function recordingClient(body: unknown) {
  const seen: URL[] = [];
  const client = createStaffClient({
    baseUrl: 'https://api.test',
    fetch: (async (req: Request) => {
      seen.push(new URL(req.url));
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch,
  });
  return { client, seen };
}

const franchise = (over: Record<string, unknown> = {}) => ({
  id: 'f1',
  name: 'Kurta Co',
  slug: 'kurta-co',
  status: 'active',
  logo: null,
  incomplete: false,
  ownerId: 'u1',
  settings: { secret: 'never read' },
  _count: { businesses: 8, staff: 3 },
  ...over,
});

describe('brand list (GET /franchise)', () => {
  it('drops deleted brands, lists drafts first and counts outlets for owners only', () => {
    const list = parseBrandList({
      franchises: [
        { ...franchise(), userRole: 'area_manager' },
        {
          ...franchise({ id: 'f2', slug: 'draft', incomplete: true }),
          userRole: 'franchise_owner',
        },
        {
          ...franchise({ id: 'f3', slug: 'gone', status: 'deleted' }),
          userRole: 'franchise_owner',
        },
        { nope: true },
      ],
    });
    expect(list.map((b) => b.id)).toEqual(['f2', 'f1']);
    expect(list[0]).toMatchObject({ role: 'franchise_owner', incomplete: true, outlets: 8 });
    // An area manager's scope is smaller than the brand: no brand-wide count.
    expect(list[1]).toMatchObject({ role: 'area_manager', outlets: null });
    expect(JSON.stringify(list)).not.toContain('never read');
  });

  it('an unknown role reads as a viewer; a malformed body is an empty list', () => {
    expect(parseBrandList({ franchises: [{ ...franchise(), userRole: 'manager' }] })[0]?.role).toBe(
      'viewer',
    );
    expect(parseBrandList(null)).toEqual([]);
  });

  it('fetchBrands reads GET /api/v1/franchise', async () => {
    const { client, seen } = recordingClient({
      franchises: [{ ...franchise(), userRole: 'franchise_owner' }],
    });
    const brands = await fetchBrands(client);
    expect(seen[0]?.pathname).toBe('/api/v1/franchise');
    expect(brands).toHaveLength(1);
  });
});

describe('brand home and outlets', () => {
  it('parses the brand, role and coverage counts', () => {
    const home = parseBrandHome({
      franchise: franchise(),
      userRole: 'viewer',
      coverage: { covered: 2, grace: 1, uncovered: 3, writable: true },
    });
    expect(home.brand).toMatchObject({ slug: 'kurta-co', role: 'viewer', outlets: null });
    expect(home.coverage).toEqual({ covered: 2, grace: 1, uncovered: 3, writable: true });
    expect(() => parseBrandHome({ userRole: 'viewer' })).toThrow();
  });

  it('a created or completed brand is the owner’s', () => {
    expect(parseCreatedBrand({ franchise: franchise({ incomplete: true }) })).toMatchObject({
      role: 'franchise_owner',
      incomplete: true,
    });
  });

  it('outlets carry kind, relation and coverage, defaulting safely', () => {
    const outlets = parseBrandOutlets({
      businesses: [
        {
          id: 'b1',
          name: 'Pune',
          slug: 'pune',
          type: 'retail',
          businessKind: 'warehouse',
          franchiseRelation: 'company',
          coverage: 'grace',
          coverageGraceUntil: '2026-11-01T00:00:00.000Z',
          razorpayKeySecret: 'x',
        },
        { id: 'b2', name: 'Nashik', coverage: 'weird' },
      ],
    });
    expect(outlets[0]).toMatchObject({
      kind: 'warehouse',
      relation: 'company',
      coverage: 'grace',
      graceUntil: '2026-11-01T00:00:00.000Z',
    });
    expect(outlets[1]).toMatchObject({ kind: 'store', relation: null, coverage: 'uncovered' });
    expect(JSON.stringify(outlets)).not.toContain('razorpay');
  });

  it('only live businesses the caller owns, in no brand, can be added', () => {
    const b = (over: Partial<BusinessSummary>): BusinessSummary => ({
      id: 'x',
      name: 'x',
      slug: 'x',
      type: 'retail',
      status: 'active',
      ownerId: 'u1',
      franchiseId: null,
      ...over,
    });
    const picked = ownedOutletCandidates(
      [
        b({ id: 'ok' }),
        b({ id: 'theirs', ownerId: 'u2' }),
        b({ id: 'branded', franchiseId: 'f9' }),
        b({ id: 'suspended', status: 'suspended' }),
      ],
      'u1',
    );
    expect(picked.map((x) => x.id)).toEqual(['ok']);
  });
});

describe('HQ reports (RX-37)', () => {
  it('compare sends the rolling period, never an outlet id', async () => {
    const { client, seen } = recordingClient({ comparison: { currencies: [] } });
    await fetchHqCompare(client, 'f1', 'week');
    expect(seen[0]?.pathname).toBe('/api/v1/franchise/f1/hq/compare');
    expect(seen[0]?.searchParams.get('period')).toBe('week');
    expect(seen[0]?.searchParams.has('businessId')).toBe(false);
  });

  it('stock sends variants for styles only, and the cursor when paging', async () => {
    const { client, seen } = recordingClient({ stock: { rows: [] } });
    await fetchHqStock(client, 'f1', { by: 'sku', variants: true, q: 'kurta', limit: 50 });
    await fetchHqStock(client, 'f1', { by: 'style', variants: true, after: 'item-9' });
    expect(Object.fromEntries(seen[0]!.searchParams)).toEqual({
      by: 'sku',
      q: 'kurta',
      limit: '50',
    });
    expect(Object.fromEntries(seen[1]!.searchParams)).toEqual({
      by: 'style',
      variants: 'true',
      after: 'item-9',
    });
    for (const url of seen) expect(url.searchParams.has('businessId')).toBe(false);
  });

  it('URL params fall back to safe defaults', () => {
    expect(hqPeriodFrom('quarter')).toBe('quarter');
    expect(hqPeriodFrom('year')).toBe('week');
    expect(hqPeriodFrom(null)).toBe('week');
    expect(hqStockByFrom('sku')).toBe('sku');
    expect(hqStockByFrom('x')).toBe('style');
  });

  it('HQ figures are class C (money): never persisted on a device', () => {
    expect(readClassOf(hqKeys.today('f1'))).toBe('C');
    expect(readClassOf(hqKeys.compare('f1', 'week'))).toBe('C');
    expect(readClassOf(hqKeys.stock('f1', 'style', true, ''))).toBe('C');
    // The brand list holds names and roles only.
    expect(readClassOf(queryKeys.account.brands())).toBe('B');
  });
});

describe('RX-42 brand admin', () => {
  it('outlets carry HQ access and the join date; the brand its founder', () => {
    const [o] = parseBrandOutlets({
      businesses: [
        { id: 'b1', hqAccess: 'console', franchiseJoinedAt: '2026-10-01T00:00:00.000Z' },
      ],
    });
    expect(o).toMatchObject({ hqAccess: 'console', joinedAt: '2026-10-01T00:00:00.000Z' });
    expect(parseBrandOutlets({ businesses: [{ id: 'b2', hqAccess: 'boss' }] })[0]?.hqAccess).toBe(
      null,
    );
    const home = parseBrandHome({ franchise: franchise(), userRole: 'franchise_owner' });
    expect(isBrandFounder(home.brand, 'u1')).toBe(true);
    expect(isBrandFounder(home.brand, 'u2')).toBe(false);
    expect(isBrandFounder(home.brand, null)).toBe(false);
  });

  it('invites, activity and the chain check hit the RX-42 routes', async () => {
    const { client, seen } = recordingClient({ invite: {}, logs: [], chain: {} });
    await createMemberInvite(client, 'f1', { email: 'a@b.test', role: 'viewer' });
    await fetchHqActivity(client, 'f1', 2);
    await verifyHqActivity(client, 'f1');
    expect(seen.map((u) => u.pathname)).toEqual([
      '/api/v1/franchise/f1/invites',
      '/api/v1/franchise/f1/activity',
      '/api/v1/franchise/f1/activity/verify',
    ]);
    expect(Object.fromEntries(seen[1]!.searchParams)).toEqual({ limit: '50', offset: '100' });
  });

  it('brand admin keys stay memory-only (never persisted)', () => {
    expect(readClassOf(hqAdminKeys.team('f1'))).toBe('C');
    expect(readClassOf(hqAdminKeys.activity('f1', 0))).toBe('C');
    expect(readClassOf(hqAdminKeys.joinCodes('f1'))).toBe('C');
  });
});
