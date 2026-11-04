import { ConflictException } from '@nestjs/common';
import type { Leftover } from './catalog-shape';

/**
 * The 409 for a barcode or SKU another live item or variant of the catalog
 * already carries (`CATALOG_CODE_TAKEN`): the `catalog_codes` registry and the
 * partial UNIQUE indexes keep codes unique per catalog. `details.codes` names
 * the codes when the write knows them (the web says which field to fix).
 */
export function catalogCodeTaken(
  codes: readonly unknown[] = [],
  message = 'A barcode or SKU in this change is already used by another item',
): ConflictException {
  const named = [
    ...new Set(codes.filter((c): c is string => typeof c === 'string')),
  ];
  return new ConflictException({
    code: 'CATALOG_CODE_TAKEN',
    message,
    ...(named.length && { details: { codes: named.slice(0, 20) } }),
  });
}

/** The codes behind duplicate-code leftovers. */
export function leftoverCodes(leftovers: readonly Leftover[]): unknown[] {
  return leftovers.map((l) => l.value);
}
