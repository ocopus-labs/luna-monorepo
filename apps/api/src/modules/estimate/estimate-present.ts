// RX-70: an estimate row as the staff API answers it. Who may see what is
// decided here once: STAFF only ever reach their own estimates (the list and
// the reads are scoped to `created_by`) and never the totals across
// estimates; the customer appears by name and the phone's last four only.
import type { Prisma } from '@prisma/client';
import {
  canDeleteEstimate,
  canConvertEstimate,
  canEditEstimate,
  canSeeRevenue,
  daysUntilExpiry,
  effectiveEstimateStatus,
  USER_ROLES,
} from '@ocopus/domain';
import { openText } from 'src/lib/crypto';
import type {
  EstimateAbilitiesDto,
  EstimateDetailDto,
  EstimateOrderLinkDto,
  EstimateSummaryDto,
  EstimateTotalsDto,
} from './dto/estimate.dto';
import type { StoredEstimatePricing } from './estimate-pricing';

/** Named strings and numbers of this module (ids, words, amounts). */
export type BusinessKey = string;
export type EstimateKey = string;
export type UserKey = string;
export type CustomerKey = string;
export type MessageText = string;
export type FreeText = string;
export type SealedText = string;
export type ShareToken = string;
export type LineIndex = number;
export type Amount = number;
export type TaxRatePercent = number;

/** Who is acting, as the controller read it. */
export interface EstimateActor {
  userId: string;
  name: string | null;
  role: string | null;
  context?: { ipAddress?: string; userAgent?: string };
}

/** The columns every read selects. */
export const ESTIMATE_SELECT = {
  id: true,
  businessId: true,
  number: true,
  financialYear: true,
  status: true,
  customerId: true,
  walkInName: true,
  issuedOn: true,
  validUntil: true,
  notes: true,
  lines: true,
  discount: true,
  pricing: true,
  currency: true,
  total: true,
  createdBy: true,
  createdAt: true,
  sentAt: true,
  acceptedAt: true,
  declinedAt: true,
  convertedAt: true,
  convertedOrderId: true,
  shareExpiresAt: true,
  updatedAt: true,
} as const satisfies Prisma.EstimateSelect;

export type EstimateRow = Prisma.EstimateGetPayload<{
  select: typeof ESTIMATE_SELECT;
}>;

/** The customer bits the list shows (name, last four). */
export interface CustomerLite {
  id: string;
  name: string;
  phoneLast4: string | null;
}

const MANAGER_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

export const isManager = (role: string | null | undefined): boolean =>
  MANAGER_ROLES.includes(role ?? '');

export const isStaff = (role: string | null | undefined): boolean =>
  role === USER_ROLES.STAFF;

/** Who reads every estimate of the business (else only their own). */
export const seesAllEstimates = (role: string | null | undefined): boolean =>
  isManager(role) || role === USER_ROLES.ACCOUNTANT;

/** What this caller may do, given the business's settings. */
export function abilitiesOf(
  actor: Pick<EstimateActor, 'role'>,
  staffCanCreate: boolean,
): EstimateAbilitiesDto {
  const manager = isManager(actor.role);
  return {
    create: manager || (isStaff(actor.role) && staffCanCreate),
    convert: manager,
    delete: manager,
    settings: manager,
    seeTotals: canSeeRevenue(actor.role),
  };
}

/** `YYYY-MM-DD` of a DATE column (Prisma reads it as UTC midnight). */
export const dateKey = (d: Date): string => d.toISOString().slice(0, 10);

/** A business date as a DATE column value. */
export const dateValue = (key: string): Date => new Date(`${key}T00:00:00Z`);

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export function pricingOf(
  row: Pick<EstimateRow, 'pricing'>,
): StoredEstimatePricing {
  const p = row.pricing as unknown as Partial<StoredEstimatePricing> | null;
  return {
    lines: p?.lines ?? [],
    totals: (p?.totals ?? {}) as EstimateTotalsDto,
  };
}

function partyOf(
  row: EstimateRow,
  customers: ReadonlyMap<string, CustomerLite>,
) {
  if (row.customerId) {
    const c = customers.get(row.customerId);
    return {
      customerId: row.customerId,
      name: c?.name ?? null,
      phoneLast4: c?.phoneLast4 ?? null,
      walkIn: false,
    };
  }
  return {
    customerId: null,
    name: openText(row.walkInName),
    phoneLast4: null,
    walkIn: true,
  };
}

export function summaryOf(
  row: EstimateRow,
  today: string,
  customers: ReadonlyMap<string, CustomerLite>,
): EstimateSummaryDto {
  const validUntil = dateKey(row.validUntil);
  return {
    id: row.id,
    number: row.number,
    status: effectiveEstimateStatus(row.status, validUntil, today),
    issuedOn: dateKey(row.issuedOn),
    validUntil,
    daysLeft: daysUntilExpiry(validUntil, today),
    party: partyOf(row, customers),
    currency: row.currency,
    // A STAFF member only reaches their own estimates; its total is what
    // the till showed them while they rang it up.
    total: Number(row.total).toFixed(2),
    lineCount: pricingOf(row).lines.length,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    convertedOrderId: row.convertedOrderId,
  };
}

export function detailOf(
  row: EstimateRow,
  p: {
    today: string;
    customers: ReadonlyMap<string, CustomerLite>;
    order: EstimateOrderLinkDto | null;
    can: EstimateAbilitiesDto;
  },
): EstimateDetailDto {
  const pricing = pricingOf(row);
  const summary = summaryOf(row, p.today, p.customers);
  const can = {
    ...p.can,
    convert: p.can.convert && canConvertEstimate(row.status),
    delete: p.can.delete && canDeleteEstimate(row.status),
  };
  return {
    ...summary,
    financialYear: row.financialYear,
    notes: openText(row.notes),
    lines: pricing.lines,
    totals: pricing.totals,
    discount:
      (row.discount as unknown as EstimateDetailDto['discount']) ?? null,
    sentAt: iso(row.sentAt),
    acceptedAt: iso(row.acceptedAt),
    declinedAt: iso(row.declinedAt),
    convertedAt: iso(row.convertedAt),
    order: p.order,
    shareExpiresAt: iso(row.shareExpiresAt),
    can,
    editable: canEditEstimate(row.status, summary.status === 'expired'),
  };
}
