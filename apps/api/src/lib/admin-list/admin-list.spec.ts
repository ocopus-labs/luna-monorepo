import { BadRequestException } from '@nestjs/common';
import {
  ADMIN_LIST_MAX_LIMIT,
  column,
  flag,
  istDateRange,
  istDayEnd,
  istDayStart,
  nullsLast,
  offsetPage,
  offsetResult,
  searchText,
  snapshotAt,
  sortOrderBy,
} from './admin-list';

/**
 * The shared admin-list contract (admin-tables brief): IST day ranges,
 * allowlisted sort with an id tie-breaker, clamped offset paging and the
 * `asOf` snapshot that keeps paging stable while rows arrive.
 */

describe('istDateRange (platform days are Asia/Kolkata)', () => {
  it('maps an IST day to [00:00 IST, next 00:00 IST)', () => {
    expect(istDayStart('2026-10-11').toISOString()).toBe(
      '2026-10-10T18:30:00.000Z',
    );
    expect(istDayEnd('2026-10-11').toISOString()).toBe(
      '2026-10-11T18:30:00.000Z',
    );
  });

  it('treats both ends as whole days, the end inclusive', () => {
    const r = istDateRange('2026-10-01', '2026-10-31');
    expect(r.gte.toISOString()).toBe('2026-09-30T18:30:00.000Z');
    expect(r.lt.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(r.lte).toBeUndefined();
  });

  it('a single day covers exactly 24 hours', () => {
    const r = istDateRange('2026-10-11', '2026-10-11');
    expect(r.lt.getTime() - r.gte.getTime()).toBe(86_400_000);
  });

  it('an instant at 23:59 IST belongs to that IST day, not the next UTC one', () => {
    const r = istDateRange('2026-10-11', '2026-10-11');
    const lateEvening = new Date('2026-10-11T23:59:00+05:30');
    const nextMorning = new Date('2026-10-12T00:01:00+05:30');
    expect(lateEvening >= r.gte && lateEvening < r.lt).toBe(true);
    expect(nextMorning < r.lt).toBe(false);
  });

  it('rolls month and year ends over correctly', () => {
    expect(istDayEnd('2026-12-31').toISOString()).toBe(
      '2026-12-31T18:30:00.000Z',
    );
    expect(istDayEnd('2028-02-28').toISOString()).toBe(
      '2028-02-28T18:30:00.000Z',
    );
  });

  it('accepts one open end', () => {
    expect(istDateRange('2026-10-01', undefined)).toEqual({
      gte: istDayStart('2026-10-01'),
    });
    expect(istDateRange(null, '2026-10-01')).toEqual({
      lt: istDayEnd('2026-10-01'),
    });
    expect(istDateRange(undefined, undefined)).toBeUndefined();
  });

  it('rejects a reversed range with INVALID_DATE_RANGE', () => {
    expect(() => istDateRange('2026-10-02', '2026-10-01')).toThrow(
      BadRequestException,
    );
    try {
      istDateRange('2026-10-02', '2026-10-01');
    } catch (e) {
      expect((e as BadRequestException).getResponse()).toMatchObject({
        code: 'INVALID_DATE_RANGE',
      });
    }
  });

  it('rejects non-dates and impossible calendar days', () => {
    for (const bad of [
      '2026-02-31',
      '2026-13-01',
      '11-10-2026',
      "2026-10-01' OR 1=1",
    ]) {
      expect(() => istDateRange(bad, undefined)).toThrow(BadRequestException);
    }
  });
});

describe('sortOrderBy (server-side sort from an allowlist)', () => {
  const COLUMNS = {
    createdAt: column('createdAt'),
    name: column('name'),
    processedAt: nullsLast('processedAt'),
  } as const;

  it('defaults to the fallback, newest first, with id as the tie-breaker', () => {
    expect(sortOrderBy(undefined, undefined, COLUMNS, 'createdAt')).toEqual([
      { createdAt: 'desc' },
      { id: 'desc' },
    ]);
  });

  it('follows the requested key and direction, the tie-breaker matching it', () => {
    expect(sortOrderBy('name', 'asc', COLUMNS, 'createdAt')).toEqual([
      { name: 'asc' },
      { id: 'asc' },
    ]);
  });

  it('puts blanks last on a nullable column in both directions', () => {
    expect(sortOrderBy('processedAt', 'asc', COLUMNS, 'createdAt')[0]).toEqual({
      processedAt: { sort: 'asc', nulls: 'last' },
    });
  });

  it('refuses keys outside the allowlist (incl. prototype keys and raw SQL)', () => {
    for (const bad of [
      'password',
      'constructor',
      '__proto__',
      'createdAt; DROP TABLE users',
    ]) {
      expect(() => sortOrderBy(bad, 'desc', COLUMNS, 'createdAt')).toThrow(
        BadRequestException,
      );
    }
  });

  it('anything but asc is desc', () => {
    expect(
      sortOrderBy('name', 'sideways' as never, COLUMNS, 'createdAt')[0],
    ).toEqual({ name: 'desc' });
  });
});

describe('offsetPage and the asOf snapshot (pagination stability)', () => {
  it('clamps page and limit', () => {
    expect(offsetPage(undefined, undefined)).toEqual({
      page: 1,
      limit: 20,
      skip: 0,
    });
    expect(offsetPage(3, 25)).toEqual({ page: 3, limit: 25, skip: 50 });
    expect(offsetPage(0, 10_000).limit).toBe(ADMIN_LIST_MAX_LIMIT);
    expect(offsetPage(-4, 0)).toEqual({ page: 1, limit: 20, skip: 0 });
  });

  it('reports totalPages and echoes the snapshot', () => {
    const asOf = new Date('2026-10-11T06:00:00Z');
    expect(offsetResult([1, 2], 41, offsetPage(1, 20), asOf)).toEqual({
      data: [1, 2],
      total: 41,
      page: 1,
      limit: 20,
      totalPages: 3,
      asOf,
    });
  });

  it('a snapshot is never in the future, and a bad one is a 400', () => {
    const now = new Date('2026-10-11T06:00:00Z');
    expect(snapshotAt(undefined, now)).toBe(now);
    expect(snapshotAt('2026-10-11T05:00:00Z', now).toISOString()).toBe(
      '2026-10-11T05:00:00.000Z',
    );
    expect(snapshotAt('2030-01-01T00:00:00Z', now)).toBe(now);
    expect(() => snapshotAt('yesterday', now)).toThrow(BadRequestException);
  });

  /**
   * Simulates the bug the snapshot prevents: page 1 is read, three rows are
   * created, page 2 is read. Without `asOf` the last rows of page 1 come
   * back on page 2; with it, page 2 continues exactly where page 1 ended.
   */
  it('new rows between two page reads neither repeat nor skip a row', () => {
    type Row = { id: string; createdAt: number };
    const rows: Row[] = Array.from({ length: 10 }, (_, i) => ({
      id: `r${String(i).padStart(2, '0')}`,
      createdAt: 1_000 + Math.floor(i / 2), // pairs share a timestamp
    }));
    const read = (all: Row[], page: number, asOf?: number) => {
      const p = offsetPage(page, 4);
      return all
        .filter((r) => asOf === undefined || r.createdAt <= asOf)
        .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
        .slice(p.skip, p.skip + p.limit)
        .map((r) => r.id);
    };
    const asOf = 1_004;
    const page1 = read(rows, 1, asOf);
    const grown = [
      ...rows,
      { id: 'n1', createdAt: 2_000 },
      { id: 'n2', createdAt: 2_000 },
      { id: 'n3', createdAt: 2_001 },
    ];
    const naive2 = read(grown, 2);
    const pinned2 = read(grown, 2, asOf);
    expect(naive2.some((id) => page1.includes(id))).toBe(true);
    expect(pinned2.some((id) => page1.includes(id))).toBe(false);
    const pinned3 = read(grown, 3, asOf);
    expect([...page1, ...pinned2, ...pinned3].sort()).toEqual(
      rows.map((r) => r.id).sort(),
    );
  });
});

describe('searchText and flag', () => {
  it('trims, bounds and drops blanks', () => {
    expect(searchText('  bandra  ')).toBe('bandra');
    expect(searchText('   ')).toBeUndefined();
    expect(searchText('x'.repeat(500))).toHaveLength(100);
  });

  it('reads only true/false', () => {
    expect(flag('true')).toBe(true);
    expect(flag('false')).toBe(false);
    expect(flag('yes')).toBeUndefined();
    expect(flag(undefined)).toBeUndefined();
  });
});
