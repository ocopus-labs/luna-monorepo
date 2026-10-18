import type { Prisma } from '@prisma/client';
import { canReadTableQr, toStaffTable } from '@ocopus/domain';
import { shortTableUrl } from './table-short-code';

/**
 * The table columns an order carries (`ORDER_TABLE_FIELDS` in
 * `@ocopus/domain`). Every order read that includes its table selects exactly
 * these, so the QR token, the stored QR image and the session's PIN and
 * device HMACs never reach an order response, a KDS board or an `order:*`
 * socket event.
 */
export const ORDER_TABLE_SELECT = {
  id: true,
  tableNumber: true,
  displayName: true,
  capacity: true,
  status: true,
} as const satisfies Prisma.TableSelect;

/** `include` fragment for an order with its table's display fields. */
export const ORDER_TABLE_INCLUDE = {
  table: { select: ORDER_TABLE_SELECT },
} as const;

/**
 * A table as the caller's role may read it on a staff route: the
 * `toStaffTable` allow-list, with the QR link only for MANAGER+
 * (`TABLE_QR_ROLES`). Apply at the response boundary of every route that
 * returns table rows.
 */
export function presentTable<T>(table: T, role: string | null | undefined): T {
  const presented = toStaffTable(table, { withQr: canReadTableQr(role) });
  return withShortQrUrl(table, presented);
}

/**
 * The printed link is the table's short link (PR D1): a table with a code
 * shows `<GUEST_ORIGIN>/t/<shortCode>`, whatever URL was stored when the
 * code was first generated (the stored long URL keeps working). The short
 * code itself is never a field of the response.
 */
function withShortQrUrl<T>(source: T, presented: T): T {
  const shortCode = (source as { shortCode?: unknown } | null)?.shortCode;
  const qr = (presented as { qrCode?: unknown } | null)?.qrCode;
  if (typeof shortCode !== 'string' || !qr || typeof qr !== 'object') {
    return presented;
  }
  return {
    ...presented,
    qrCode: { ...(qr as object), url: shortTableUrl(shortCode) },
  };
}

/** {@link presentTable} over a list. */
export function presentTables<T>(
  tables: readonly T[],
  role: string | null | undefined,
): T[] {
  return tables.map((t) => presentTable(t, role));
}
