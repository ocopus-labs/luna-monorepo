import { describe, expect, it } from 'vitest';
import { presetOf, presetRange } from './date-range';
import {
  apiParams,
  filterSignature,
  readList,
  resetFilters,
  sortChange,
  sortTo,
  type ListSpec,
} from './list-url';

const SPEC: ListSpec = {
  facets: { status: ['active', 'suspended'], plan: null },
  sortKeys: ['createdAt', 'name'],
  defaultSort: 'createdAt',
  dates: true,
  search: true,
};
const at = (q: string) => new URL(`https://ocopus.test/admin/businesses${q}`);

describe('readList (URL → list state)', () => {
  it('defaults to newest first, page 1, nothing filtered', () => {
    const v = readList(at(''), SPEC);
    expect(v).toMatchObject({
      sortBy: 'createdAt',
      sortOrder: 'desc',
      customSort: false,
      page: 1,
      activeFilters: 0,
      search: null,
      from: null,
      to: null,
    });
    expect(apiParams(v)).toEqual({});
  });

  it('reads facets, search, IST days, sort and page', () => {
    const v = readList(
      at(
        '?status=active&plan=pro&q=%20bandra%20&from=2026-10-01&to=2026-10-11&sort=name&order=asc&page=3',
      ),
      SPEC,
    );
    expect(v.facets).toEqual({ status: 'active', plan: 'pro' });
    expect(v.search).toBe('bandra');
    expect(v.page).toBe(3);
    expect(v.activeFilters).toBe(4); // status, plan, search, dates
    expect(apiParams(v)).toEqual({
      status: 'active',
      plan: 'pro',
      search: 'bandra',
      from: '2026-10-01',
      to: '2026-10-11',
      sortBy: 'name',
      sortOrder: 'asc',
    });
  });

  it('drops what the server would refuse instead of sending a 400', () => {
    const v = readList(
      at("?status=everything&plan=x'%20OR%201=1&from=yesterday&sort=password&order=up&page=-2"),
      SPEC,
    );
    expect(v.facets).toEqual({ status: null, plan: null });
    expect(v.from).toBeNull();
    expect(v.sortBy).toBe('createdAt');
    expect(v.sortOrder).toBe('desc');
    expect(v.page).toBe(1);
  });

  it('drops a reversed date range', () => {
    const v = readList(at('?from=2026-10-11&to=2026-10-01'), SPEC);
    expect([v.from, v.to]).toEqual([null, null]);
  });

  it('reads prefixed keys for a list that shares its page', () => {
    const spec = { ...SPEC, prefix: 'drift' };
    const v = readList(at('?status=active&drift_status=suspended&drift_q=abc&drift_page=2'), spec);
    expect(v.facets.status).toBe('suspended');
    expect(v.search).toBe('abc');
    expect(v.page).toBe(2);
    expect(resetFilters(spec)).toEqual({
      drift_q: null,
      drift_from: null,
      drift_to: null,
      drift_page: null,
      drift_status: null,
      drift_plan: null,
    });
  });
});

describe('sort and reset', () => {
  it('a new column starts at its first direction; the same column flips', () => {
    const v = readList(at(''), SPEC);
    expect(sortChange(v, SPEC, 'name', 'asc')).toEqual({ sort: 'name', order: 'asc', page: null });
    const byName = readList(at('?sort=name&order=asc'), SPEC);
    expect(sortChange(byName, SPEC, 'name', 'asc')).toEqual({
      sort: 'name',
      order: 'desc',
      page: null,
    });
  });

  it('going back to newest first clears the sort keys', () => {
    const oldest = readList(at('?sort=createdAt&order=asc'), SPEC);
    expect(sortChange(oldest, SPEC, 'createdAt', 'desc')).toEqual({
      sort: null,
      order: null,
      page: null,
    });
  });

  it('reset clears filters and the page but keeps the sort', () => {
    const r = resetFilters(SPEC);
    expect(r).toEqual({ q: null, from: null, to: null, page: null, status: null, plan: null });
    expect('sort' in r).toBe(false);
  });

  it('the snapshot signature ignores the page', () => {
    const a = readList(at('?status=active&page=1'), SPEC);
    const b = readList(at('?status=active&page=4'), SPEC);
    const c = readList(at('?status=suspended&page=4'), SPEC);
    expect(filterSignature(a)).toBe(filterSignature(b));
    expect(filterSignature(a)).not.toBe(filterSignature(c));
  });
});

describe('IST date presets', () => {
  // 11 Oct 2026, 02:00 IST = 10 Oct 20:30 UTC: the IST day is the 11th.
  const now = new Date('2026-10-10T20:30:00Z');

  it('computes presets on the IST calendar, not the browser’s', () => {
    expect(presetRange('today', now)).toEqual({ from: '2026-10-11', to: '2026-10-11' });
    expect(presetRange('7d', now)).toEqual({ from: '2026-10-05', to: '2026-10-11' });
    expect(presetRange('30d', now)).toEqual({ from: '2026-09-12', to: '2026-10-11' });
    expect(presetRange('month', now)).toEqual({ from: '2026-10-01', to: '2026-10-11' });
    expect(presetRange('any', now)).toBeNull();
  });

  it('recognises a preset from the URL, else custom', () => {
    expect(presetOf(null, null, now)).toBe('any');
    expect(presetOf('2026-10-05', '2026-10-11', now)).toBe('7d');
    expect(presetOf('2026-10-01', '2026-10-11', now)).toBe('month');
    expect(presetOf('2026-09-01', '2026-09-30', now)).toBe('custom');
  });
});

describe('facet rules mirror the API DTOs', () => {
  const spec: ListSpec = {
    facets: { plan: /^[a-z0-9-]{1,64}$/, businessId: null, field: ['plan', 'amount'] },
    sortKeys: ['lastSeenAt', 'resolvedAt'],
    defaultSort: 'lastSeenAt',
    defaultSortFor: (f) => (f.field === 'amount' ? 'resolvedAt' : 'lastSeenAt'),
    dates: true,
  };

  it('drops values the server would 400 on', () => {
    const v = readList(at('?plan=Pro&businessId=a.b&from=2026-02-31'), spec);
    expect(v.facets).toEqual({ plan: null, businessId: null, field: null });
    expect(v.from).toBeNull();
    const ok = readList(at('?plan=pro-v2&businessId=0b5c3d1e-1111&from=2028-02-29'), spec);
    expect(ok.facets.plan).toBe('pro-v2');
    expect(ok.facets.businessId).toBe('0b5c3d1e-1111');
    expect(ok.from).toBe('2028-02-29');
  });

  it('a facet-dependent default sort is not sent and shows on its column', () => {
    const v = readList(at('?field=amount'), spec);
    expect(v.sortBy).toBe('resolvedAt');
    expect(v.customSort).toBe(false);
    expect(apiParams(v)).toEqual({ field: 'amount' });
    expect(sortChange(v, spec, 'resolvedAt', 'desc')).toEqual({
      sort: 'resolvedAt',
      order: 'asc',
      page: null,
    });
  });
});

describe('sortTo (DataTable header)', () => {
  const spec: ListSpec = { facets: {}, sortKeys: ['createdAt', 'name'], defaultSort: 'createdAt' };

  it('writes the exact order, and the default order clears the keys', () => {
    expect(sortTo(spec, {}, 'name', 'asc')).toEqual({ sort: 'name', order: 'asc', page: null });
    expect(sortTo(spec, {}, 'createdAt', 'asc')).toEqual({
      sort: 'createdAt',
      order: 'asc',
      page: null,
    });
    expect(sortTo(spec, {}, 'createdAt', 'desc')).toEqual({ sort: null, order: null, page: null });
  });

  it('uses the prefix of an embedded list', () => {
    expect(sortTo({ ...spec, prefix: 'drift' }, {}, 'name', 'desc')).toEqual({
      drift_sort: 'name',
      drift_order: 'desc',
      drift_page: null,
    });
  });
});
