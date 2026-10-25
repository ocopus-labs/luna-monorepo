import { USER_ROLES } from '@ocopus/domain/browser';
import type { BusinessSummary } from '../business/context';

/**
 * RX-38 Brand HQ (franchise-plan §5, F6a): the views the HQ web reads from
 * the franchise routes whose responses aren't described in the contract
 * (`GET /franchise`, `GET /franchise/slug/:slug`, `GET /franchise/:id/
 * businesses`, create and complete). Only the fields the screens show are
 * kept; gateway secrets never reach this side (the API strips them).
 */

/** The franchise roles the API returns (`readFranchiseRole`). */
export type BrandRole = 'franchise_owner' | 'area_manager' | 'viewer';
export type BrandCoverageState = 'covered' | 'grace' | 'uncovered';

export interface BrandSummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly status: string;
  readonly logo: string | null;
  /** A draft brand still in the create wizard (RX-35). */
  readonly incomplete: boolean;
  readonly role: BrandRole;
  /** The brand's outlet count: owners only (an area manager's scope is smaller). */
  readonly outlets: number | null;
  /** The founding owner's user id (RX-42: founder-only owner invites, delete). */
  readonly ownerId: string | null;
}

export interface BrandCoverageSummary {
  readonly covered: number;
  readonly grace: number;
  readonly uncovered: number;
  /** HQ changes are allowed (at least one covered outlet). */
  readonly writable: boolean;
}

export interface BrandHome {
  readonly brand: BrandSummary;
  readonly coverage: BrandCoverageSummary;
}

export interface BrandOutlet {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: string;
  readonly status: string;
  readonly kind: 'store' | 'warehouse';
  readonly relation: 'company' | 'franchisee' | null;
  /** RX-42: what HQ may do at the outlet (`console` reads only). */
  readonly hqAccess: 'console' | 'manager' | null;
  /** When it joined the brand (HQ sees nothing from before). */
  readonly joinedAt: string | null;
  readonly coverage: BrandCoverageState;
  readonly graceUntil: string | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const count = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;

export function brandRoleOf(v: unknown): BrandRole {
  return v === 'franchise_owner' || v === 'area_manager' ? v : 'viewer';
}

/** Owners run the brand (create, add outlets, finish a draft). */
export const isBrandOwner = (role: BrandRole): boolean => role === 'franchise_owner';

/** The founding owner: invites other owners, deletes the brand (RX-42). */
export const isBrandFounder = (brand: BrandSummary, userId: string | null | undefined): boolean =>
  !!userId && brand.ownerId === userId;

/** The roles an HQ invite may grant (`franchise_owner`: founder only). */
export const HQ_INVITE_ROLES = ['area_manager', 'viewer', 'franchise_owner'] as const;
export type HqInviteRole = (typeof HQ_INVITE_ROLES)[number];

function parseBrand(f: Record<string, unknown>, role: unknown): BrandSummary | null {
  if (typeof f.id !== 'string' || typeof f.slug !== 'string') return null;
  const r = brandRoleOf(role);
  const c = isRecord(f._count) ? f._count : {};
  return {
    id: f.id,
    name: str(f.name),
    slug: f.slug,
    status: str(f.status, 'active'),
    logo: strOrNull(f.logo),
    incomplete: f.incomplete === true,
    role: r,
    // `create`/`complete` return the bare row (no `_count`): unknown, not 0.
    outlets: isBrandOwner(r) && isRecord(f._count) ? count(c.businesses) : null,
    ownerId: strOrNull(f.ownerId),
  };
}

/** `GET /franchise`: the caller's brands, without deleted ones, drafts first. */
export function parseBrandList(raw: unknown): BrandSummary[] {
  const list = isRecord(raw) && Array.isArray(raw.franchises) ? raw.franchises : [];
  return list
    .flatMap((f) => {
      if (!isRecord(f)) return [];
      const b = parseBrand(f, f.userRole);
      return b && b.status !== 'deleted' ? [b] : [];
    })
    .sort((a, b) => Number(b.incomplete) - Number(a.incomplete));
}

export function parseCoverageSummary(raw: unknown): BrandCoverageSummary {
  const c = isRecord(raw) ? raw : {};
  return {
    covered: count(c.covered),
    grace: count(c.grace),
    uncovered: count(c.uncovered),
    writable: c.writable === true,
  };
}

/** `GET /franchise/slug/:slug` and `GET /franchise/:id`. */
export function parseBrandHome(raw: unknown): BrandHome {
  const r = isRecord(raw) ? raw : {};
  const brand = isRecord(r.franchise) ? parseBrand(r.franchise, r.userRole) : null;
  if (!brand) throw new TypeError('Brand response without a franchise');
  return { brand, coverage: parseCoverageSummary(r.coverage) };
}

/** `POST /franchise` and `POST /franchise/:id/complete`: the brand row (owner). */
export function parseCreatedBrand(raw: unknown): BrandSummary {
  const r = isRecord(raw) ? raw : {};
  const brand = isRecord(r.franchise) ? parseBrand(r.franchise, USER_ROLES.FRANCHISE_OWNER) : null;
  if (!brand) throw new TypeError('Brand response without a franchise');
  return brand;
}

const coverageOf = (v: unknown): BrandCoverageState =>
  v === 'covered' || v === 'grace' ? v : 'uncovered';

/** `GET /franchise/:id/businesses`: the outlets in the caller's HQ scope. */
export function parseBrandOutlets(raw: unknown): BrandOutlet[] {
  const list = isRecord(raw) && Array.isArray(raw.businesses) ? raw.businesses : [];
  return list.flatMap((b) =>
    isRecord(b) && typeof b.id === 'string'
      ? [
          {
            id: b.id,
            name: str(b.name),
            slug: str(b.slug),
            type: str(b.type),
            status: str(b.status, 'active'),
            kind: b.businessKind === 'warehouse' ? ('warehouse' as const) : ('store' as const),
            relation:
              b.franchiseRelation === 'company' || b.franchiseRelation === 'franchisee'
                ? b.franchiseRelation
                : null,
            // As the server reads it: a missing value is `manager` at a
            // company outlet and `console` at a franchisee's.
            hqAccess:
              b.hqAccess === 'console' || b.hqAccess === 'manager'
                ? b.hqAccess
                : b.franchiseRelation === 'company'
                  ? 'manager'
                  : b.franchiseRelation === 'franchisee'
                    ? 'console'
                    : null,
            joinedAt: strOrNull(b.franchiseJoinedAt),
            coverage: coverageOf(b.coverage),
            graceUntil: strOrNull(b.coverageGraceUntil),
          },
        ]
      : [],
  );
}

/**
 * The create wizard's "add a business you own" list: businesses the caller
 * owns of record, live and in no brand. The server checks the same
 * (`OUTLET_IN_FRANCHISE`, `OUTLET_NOT_ELIGIBLE`, owner only); this only
 * keeps the list honest.
 */
export function ownedOutletCandidates(
  businesses: readonly BusinessSummary[],
  userId: string,
): BusinessSummary[] {
  return businesses.filter((b) => b.ownerId === userId && !b.franchiseId && b.status === 'active');
}

/** Rolling ranges for Compare, read on each outlet's own clock (`period`). */
export const HQ_PERIODS = ['today', 'yesterday', 'week', 'month', 'quarter'] as const;
export type HqPeriod = (typeof HQ_PERIODS)[number];

export function hqPeriodFrom(v: string | null | undefined): HqPeriod {
  return (HQ_PERIODS as readonly string[]).includes(v ?? '') ? (v as HqPeriod) : 'week';
}

export type HqStockBy = 'style' | 'sku';
export function hqStockByFrom(v: string | null | undefined): HqStockBy {
  return v === 'sku' ? 'sku' : 'style';
}
