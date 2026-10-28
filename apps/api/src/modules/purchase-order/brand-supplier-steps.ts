import type { Prisma, BrandSupplier } from '@prisma/client';
import { supplierCodeKey, type BrandSupplierSkipReason } from '@ocopus/domain';
import type { HqOutlet } from 'src/lib/franchise';
import { normalizePhone } from 'src/lib/common';
import { sealSupplierBank, supplierNameKey } from './supplier.service';
import type {
  BrandSupplierLinkDto,
  BrandSupplierOutletResultDto,
  UpdateBrandSupplierDto,
} from './dto/brand-supplier.dto';

/**
 * RX-51 brand supplier master, the pure steps `BrandSupplierService` is
 * made of: what an edit writes and audits, which outlet supplier a link
 * adopts, and the per-outlet results. No I/O; the service keeps every
 * query, lock and transaction in the order it always had. Bank details only
 * ever pass through here as the sealed envelope (`sealSupplierBank`).
 */

export type OutletOutcome = Omit<BrandSupplierOutletResultDto, 'name'>;
type UpdateInput = Prisma.BrandSupplierUpdateManyMutationInput;
type Dto = UpdateBrandSupplierDto;

/** A name as stored: trimmed, inner runs of spaces made one. */
export const cleanName = (name: string) => name.trim().replace(/\s+/g, ' ');

export function phoneOf(phone: string | null | undefined) {
  if (phone == null) return phone;
  return normalizePhone(phone) ?? phone;
}

/** The name and code an edit sets (undefined: not sent). */
export interface NameAndCode {
  name: string | undefined;
  code: string | null | undefined;
}

export function nameAndCodeOf(dto: Dto): NameAndCode {
  return {
    name: dto.name !== undefined ? cleanName(dto.name) : undefined,
    code: dto.code !== undefined ? supplierCodeKey(dto.code) : undefined,
  };
}

/** One sent field's columns (nothing when the field wasn't sent). */
type FieldCopy = (dto: Dto) => UpdateInput | null;

const sent =
  <K extends keyof Dto>(
    key: K,
    columns: (value: Dto[K]) => UpdateInput = (value) => ({ [key]: value }),
  ): FieldCopy =>
  (dto) =>
    dto[key] === undefined ? null : columns(dto[key]);

/** Copied before the GSTIN-derived identity (state, PAN), in this order. */
const BEFORE_IDENTITY: readonly FieldCopy[] = [
  sent('contactPerson'),
  sent('phone', (v) => ({ phone: phoneOf(v) })),
  sent('email', (v) => ({ email: v?.toLowerCase() ?? null })),
  sent('address'),
  sent('city'),
  sent('pincode'),
];

/** Copied after it, in this order. */
const AFTER_IDENTITY: readonly FieldCopy[] = [
  sent('taxId'),
  sent('categories', (v) => ({ categories: [...new Set(v)] })),
  sent('paymentTerms'),
  sent('creditDays'),
  sent('bank', (v) => sealSupplierBank(v ?? null)),
  sent('notes'),
  sent('status'),
];

const copies = (dto: Dto, fields: readonly FieldCopy[]) =>
  fields.map((f) => f(dto));

/**
 * The brand row's update for an edit: only the fields sent, in the order
 * the audit lists them, then the version bump.
 */
export function brandUpdateData(
  dto: Dto,
  edit: NameAndCode & { identity: UpdateInput },
): UpdateInput {
  const { name, code } = edit;
  return Object.assign(
    {},
    name !== undefined ? { name, nameKey: supplierNameKey(name) } : null,
    code !== undefined ? { code } : null,
    ...copies(dto, BEFORE_IDENTITY),
    edit.identity,
    ...copies(dto, AFTER_IDENTITY),
    { version: { increment: 1 } },
  ) as UpdateInput;
}

const BANK_COLUMNS = new Set(['bankDetails', 'bankAccountLast4']);

/** A column as an audit names it: the two bank columns are one "bank". */
const auditName = (column: string) =>
  BANK_COLUMNS.has(column) ? 'bank' : column;

/** The field names an edit's audit row lists (never values). */
export function editedFields(data: UpdateInput): string[] {
  const names = Object.keys(data)
    .filter((k) => k !== 'version' && k !== 'nameKey')
    .map(auditName);
  return [...new Set(names)];
}

const sameValue = (was: unknown, v: unknown) => {
  if (!Array.isArray(v)) return (was ?? null) === (v ?? null);
  const sorted = (a: unknown[]) => JSON.stringify([...a].sort());
  return sorted(v) === sorted((was as unknown[]) ?? []);
};

/** The managed columns whose value `data` changes (bank reported once). */
export function changedColumns(
  before: Record<string, unknown>,
  data: Record<string, unknown>,
): string[] {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(data)) {
    if (k === 'nameKey' || sameValue(before[k], v)) continue;
    out.add(auditName(k));
  }
  return [...out];
}

export function skip(
  businessId: string,
  reason: BrandSupplierSkipReason,
): OutletOutcome {
  return { businessId, status: 'skipped', reason, supplierId: null };
}

/** An outlet HQ leaves alone, with why. */
export function skippedAt(
  o: HqOutlet,
  reason: BrandSupplierSkipReason,
): BrandSupplierOutletResultDto {
  return { ...skip(o.businessId, reason), name: o.name };
}

/** An outlet supplier a link could adopt (same name or GSTIN). */
export interface AdoptCandidate {
  id: string;
  nameKey: string;
  taxId: string | null;
  brandSupplierId: string | null;
}

/**
 * What linking does with the outlet's own suppliers: one unlinked match
 * with no other GSTIN is adopted, none means create, anything else is
 * left alone with a reason.
 */
export function adoptVerdict(
  candidates: readonly AdoptCandidate[],
  row: Pick<BrandSupplier, 'taxId'>,
): { adopt: string } | { create: true } | { skip: BrandSupplierSkipReason } {
  if (candidates.length > 1) return { skip: 'conflict' };
  const hit = candidates[0];
  if (!hit) return { create: true };
  if (hit.brandSupplierId) return { skip: 'name_taken' };
  if (gstinDiffers(hit.taxId, row.taxId)) return { skip: 'conflict' };
  return { adopt: hit.id };
}

function gstinDiffers(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return a !== b;
}

/** A linked outlet supplier against the brand row's version. */
export function linkView(
  s: {
    id: string;
    businessId: string;
    brandVersion: number | null;
    brandSyncedAt: Date | null;
  },
  at: { outletName: string; brandVersion: number },
): BrandSupplierLinkDto {
  return {
    businessId: s.businessId,
    outletName: at.outletName,
    supplierId: s.id,
    state: (s.brandVersion ?? 0) >= at.brandVersion ? 'in_sync' : 'out_of_date',
    syncedAt: s.brandSyncedAt?.toISOString() ?? null,
  };
}
