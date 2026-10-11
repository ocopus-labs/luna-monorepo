import { BadRequestException } from '@nestjs/common';
import { PLATFORM_TIME_ZONE } from 'src/lib/billing/period';
import { zonedWallClockToUtc } from 'src/lib/common/utils/date.util';

/**
 * One way to page, sort and date-filter every platform-admin list
 * (admin-tables brief): newest first by default, server-side sort from an
 * allowlist with `id` as the tie-breaker, platform days in Asia/Kolkata as
 * `[from 00:00 IST, day after to 00:00 IST)`, and an `asOf` snapshot so
 * paging an offset list never repeats or skips a row while new rows arrive.
 *
 * Nothing here builds SQL: callers pass the results to Prisma as parameters.
 */

export const ADMIN_LIST_MAX_LIMIT = 100;
export const ADMIN_LIST_MAX_PAGE = 10_000;
export const ADMIN_SEARCH_MAX = 100;
export const SORT_ORDERS = ['asc', 'desc'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

/** `YYYY-MM-DD`, an IST calendar day. */
export const IST_DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A free-text token that is safe to pass on (Prisma parameterises it). */
export const SLUG_TOKEN = /^[A-Za-z0-9_.:-]{1,80}$/;

function dayParts(key: string): [number, number, number] {
  const m = IST_DAY_KEY.exec(key);
  if (!m) {
    throw new BadRequestException({
      code: 'INVALID_DATE',
      message: `Expected a YYYY-MM-DD date, got "${key}".`,
    });
  }
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // Reject 2026-02-31 and friends instead of letting Date roll them over.
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() !== mo - 1 ||
    probe.getUTCDate() !== d
  ) {
    throw new BadRequestException({
      code: 'INVALID_DATE',
      message: `${key} is not a calendar date.`,
    });
  }
  return [y, mo, d];
}

/** 00:00 IST at the start of `key`. */
export function istDayStart(key: string): Date {
  const [y, m, d] = dayParts(key);
  return zonedWallClockToUtc(y, m, d, PLATFORM_TIME_ZONE);
}

/** 00:00 IST on the day after `key` (Date.UTC normalises the overflow). */
export function istDayEnd(key: string): Date {
  const [y, m, d] = dayParts(key);
  return zonedWallClockToUtc(y, m, d + 1, PLATFORM_TIME_ZONE);
}

export interface InstantFilter {
  gte?: Date;
  lt?: Date;
  lte?: Date;
}

/**
 * IST days to a Prisma `DateTime` filter, both ends inclusive as days:
 * `from=2026-10-01&to=2026-10-01` is that whole IST day. `undefined` when
 * neither is set. A reversed range is a 400, not an empty list.
 */
export function istDateRange(
  from?: string | null,
  to?: string | null,
): InstantFilter | undefined {
  if (!from && !to) return undefined;
  const out: InstantFilter = {};
  if (from) out.gte = istDayStart(from);
  if (to) out.lt = istDayEnd(to);
  if (out.gte && out.lt && out.gte >= out.lt) {
    throw new BadRequestException({
      code: 'INVALID_DATE_RANGE',
      message: 'The start date must be on or before the end date.',
    });
  }
  return out;
}

/** A snapshot instant (`asOf`), or now. Never later than now. */
export function snapshotAt(asOf?: string | null, now = new Date()): Date {
  if (!asOf) return now;
  const at = new Date(asOf);
  if (Number.isNaN(at.getTime())) {
    throw new BadRequestException({
      code: 'INVALID_DATE',
      message: 'asOf must be an ISO-8601 instant.',
    });
  }
  return at > now ? now : at;
}

/**
 * `[{ <column>: dir }, { id: dir }]` from a sort allowlist. The DTO has
 * already rejected unknown keys; this re-checks so a service called from
 * elsewhere can't pass a raw column name through.
 */
export function sortOrderBy<K extends string>(
  sortBy: string | null | undefined,
  sortOrder: SortOrder | null | undefined,
  columns: Readonly<Record<K, (dir: SortOrder) => object>>,
  fallback: NoInfer<K>,
  tieBreak: (dir: SortOrder) => object = (dir) => ({ id: dir }),
): object[] {
  const key = (sortBy ?? fallback) as K;
  if (!Object.prototype.hasOwnProperty.call(columns, key)) {
    throw new BadRequestException({
      code: 'INVALID_SORT',
      message: `Can't sort by "${String(sortBy)}". Allowed: ${Object.keys(columns).join(', ')}.`,
    });
  }
  const dir: SortOrder = sortOrder === 'asc' ? 'asc' : 'desc';
  return [columns[key](dir), tieBreak(dir)];
}

/** A nullable column sorted with its blanks at the end in either direction. */
export const nullsLast =
  <F extends string>(field: F) =>
  (dir: SortOrder) =>
    ({ [field]: { sort: dir, nulls: 'last' } }) as Record<
      F,
      { sort: SortOrder; nulls: 'last' }
    >;

/** A plain column. */
export const column =
  <F extends string>(field: F) =>
  (dir: SortOrder) =>
    ({ [field]: dir }) as Record<F, SortOrder>;

export interface OffsetPage {
  page: number;
  limit: number;
  skip: number;
}

export function offsetPage(
  page: number | null | undefined,
  limit: number | null | undefined,
  defaultLimit = 20,
): OffsetPage {
  const safeLimit = Math.min(
    Math.max(Math.floor(limit ?? defaultLimit) || defaultLimit, 1),
    ADMIN_LIST_MAX_LIMIT,
  );
  const safePage = Math.min(
    Math.max(Math.floor(page ?? 1) || 1, 1),
    ADMIN_LIST_MAX_PAGE,
  );
  return { page: safePage, limit: safeLimit, skip: (safePage - 1) * safeLimit };
}

export interface OffsetResult<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** The snapshot this page was read at; send it back for the next page. */
  asOf: Date;
}

export function offsetResult<T>(
  data: T[],
  total: number,
  p: OffsetPage,
  asOf: Date,
): OffsetResult<T> {
  return {
    data,
    total,
    page: p.page,
    limit: p.limit,
    totalPages: Math.ceil(total / p.limit),
    asOf,
  };
}

/** Trimmed search text, or undefined when blank. */
export function searchText(v: string | null | undefined): string | undefined {
  const t = v?.trim();
  return t ? t.slice(0, ADMIN_SEARCH_MAX) : undefined;
}

/** `'true'` / `'false'` query flags. */
export function flag(
  v: string | boolean | null | undefined,
): boolean | undefined {
  if (v === true || v === 'true') return true;
  if (v === false || v === 'false') return false;
  return undefined;
}
