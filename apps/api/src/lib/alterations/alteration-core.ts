import { UnprocessableEntityException } from '@nestjs/common';
import {
  ALTERATION_LIMITS,
  ALTERATION_WORK_KINDS,
  isAlterationServiceCode,
  type AlterationMeasurement,
} from '@ocopus/domain';
import { openText, sealText } from 'src/lib/crypto';
import { roundMoney } from 'src/lib/payments/order-payment.util';
import { scrubContactDetails } from 'src/lib/common/utils/audit-redaction.util';

/**
 * RX-49: the pure rules of an alteration ticket (no Nest, no database):
 * input checks, the sealed measurements, and what makes an order line a
 * valid charge. The service (`modules/alteration`) does the reads and
 * writes.
 */

export const alterationInvalid = (field: string, message: string) =>
  new UnprocessableEntityException({
    code: 'ALTERATION_INVALID',
    message,
    details: { field },
  });

export const alterationLineInvalid = (field: string, message: string) =>
  new UnprocessableEntityException({
    code: 'ALTERATION_LINE_INVALID',
    message,
    details: { field },
  });

export const alterationChargeInvalid = (field: string, message: string) =>
  new UnprocessableEntityException({
    code: 'ALTERATION_CHARGE_INVALID',
    message,
    details: { field },
  });

/** Trimmed, de-duplicated work kinds in the canonical order; at least one. */
export function normalizeWork(work: readonly string[] | undefined): string[] {
  const picked = new Set((work ?? []).map((w) => String(w).trim()));
  const out = ALTERATION_WORK_KINDS.filter((k) => picked.has(k));
  if (out.length !== picked.size) {
    throw alterationInvalid('work', 'Pick the work from the list.');
  }
  if (out.length === 0) {
    throw alterationInvalid('work', 'Pick at least one alteration.');
  }
  return out;
}

/** `other` needs a description; an empty one is null. */
export function normalizeDescription(
  work: readonly string[],
  description: string | null | undefined,
): string | null {
  const d = (description ?? '').trim();
  if (work.includes('other') && !d) {
    throw alterationInvalid('description', 'Say what the other alteration is.');
  }
  if (d.length > ALTERATION_LIMITS.descriptionMax) {
    throw alterationInvalid('description', 'The description is too long.');
  }
  // Plaintext (the board shows it): a phone or an email typed here goes.
  return d ? scrubContactDetails(d, ALTERATION_LIMITS.descriptionMax) : null;
}

/** Trimmed measurement pairs (empty rows dropped), within the limits. */
export function normalizeMeasurements(
  rows: readonly { label?: unknown; value?: unknown }[] | undefined,
): AlterationMeasurement[] {
  const out: AlterationMeasurement[] = [];
  for (const row of rows ?? []) {
    const label = typeof row?.label === 'string' ? row.label.trim() : '';
    const value = typeof row?.value === 'string' ? row.value.trim() : '';
    if (!label && !value) continue;
    if (!label || !value) {
      throw alterationInvalid(
        'measurements',
        'Each measurement needs a name and a value.',
      );
    }
    if (
      label.length > ALTERATION_LIMITS.measurementLabelMax ||
      value.length > ALTERATION_LIMITS.measurementValueMax
    ) {
      throw alterationInvalid('measurements', 'A measurement is too long.');
    }
    out.push({ label, value });
  }
  if (out.length > ALTERATION_LIMITS.maxMeasurements) {
    throw alterationInvalid('measurements', 'Too many measurements.');
  }
  return out;
}

/** Sealed JSON for the column; null when there are none. */
export function sealMeasurements(
  rows: readonly AlterationMeasurement[],
): string | null {
  return rows.length ? sealText(JSON.stringify(rows)) : null;
}

/** The sealed column opened (bad or missing data → []). */
export function parseSealedMeasurements(
  sealed: string | null | undefined,
): AlterationMeasurement[] {
  const plain = openText(sealed);
  if (!plain) return [];
  try {
    const parsed: unknown = JSON.parse(plain);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (r): r is AlterationMeasurement =>
          !!r &&
          typeof (r as AlterationMeasurement).label === 'string' &&
          typeof (r as AlterationMeasurement).value === 'string',
      )
      .map((r) => ({ label: r.label, value: r.value }));
  } catch {
    return [];
  }
}

/** Notes trimmed and sealed (null when empty). */
export function sealNotes(notes: string | null | undefined): string | null {
  const n = (notes ?? '').trim();
  if (n.length > ALTERATION_LIMITS.notesMax) {
    throw alterationInvalid('notes', 'The notes are too long.');
  }
  return n ? sealText(n) : null;
}

/** Trimmed, or null when empty. */
const trimmedOrNull = (v: string | null | undefined): string | null =>
  (v ?? '').trim() || null;

/** An outside tailor's name, length-checked. */
function outsideTailorName(name: string | null): string | null {
  if (!name) return null;
  if (name.length > ALTERATION_LIMITS.tailorNameMax) {
    throw alterationInvalid('tailorName', 'The tailor’s name is too long.');
  }
  // A business name, plaintext: a number typed with it goes.
  return scrubContactDetails(name, ALTERATION_LIMITS.tailorNameMax);
}

/** At most one of a member and an outside name; both empty = unassigned. */
export function normalizeTailor(
  tailorUserId: string | null | undefined,
  tailorName: string | null | undefined,
): { tailorUserId: string | null; tailorName: string | null } {
  const id = trimmedOrNull(tailorUserId);
  const name = trimmedOrNull(tailorName);
  if (id && name) {
    throw alterationInvalid(
      'tailor',
      'Pick a team member or type an outside tailor, not both.',
    );
  }
  return { tailorUserId: id, tailorName: outsideTailorName(name) };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` that is a real date. */
const isIsoDate = (d: string): boolean =>
  DATE_RE.test(d) && !Number.isNaN(Date.parse(d));

/** Days from `from` to `to` (both YYYY-MM-DD). */
function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );
}

/**
 * A due date on or after the business's today, at most `maxDueDays` ahead.
 * `allowPast` keeps an existing ticket's date when only other fields change.
 */
export function checkDueDate(
  dueDate: string,
  businessToday: string,
  opts: { allowPast?: boolean } = {},
): string {
  if (!isIsoDate(dueDate)) {
    throw alterationInvalid('dueDate', 'Pick a due date.');
  }
  const ahead = daysBetween(businessToday, dueDate);
  if (ahead < 0 && !opts.allowPast) {
    throw alterationInvalid('dueDate', 'The due date can’t be in the past.');
  }
  if (ahead > ALTERATION_LIMITS.maxDueDays) {
    throw alterationInvalid(
      'dueDate',
      `The due date must be within ${ALTERATION_LIMITS.maxDueDays} days.`,
    );
  }
  return dueDate;
}

/** One line of `orders.items` as the ticket reads it. */
export interface OrderLineLike {
  id?: unknown;
  menuItemId?: unknown;
  name?: unknown;
  status?: unknown;
  quantity?: unknown;
  totalPrice?: unknown;
}

/** The live line with this id, or null (missing or cancelled). */
export function liveLine(
  items: unknown,
  lineId: string,
): (OrderLineLike & { id: string; name: string }) | null {
  if (!Array.isArray(items)) return null;
  const line = (items as OrderLineLike[]).find((l) => l?.id === lineId);
  if (!line || line.status === 'cancelled') return null;
  return {
    ...line,
    id: lineId,
    name: typeof line.name === 'string' ? line.name : '',
  };
}

/** Order statuses a ticket can't be opened on. */
export const CLOSED_ORDER_STATUSES = ['cancelled', 'refunded'] as const;

/**
 * True when a catalog item may charge for an alteration: a tailoring /
 * repair service code (SAC 9987/9988). Availability is checked by the
 * caller where it matters (a new separate bill), not for a line already sold.
 */
export function isChargeItem(item: {
  taxCode?: unknown;
  isAvailable?: unknown;
}): boolean {
  return (
    typeof item.taxCode === 'string' && isAlterationServiceCode(item.taxCode)
  );
}

/** Where a ticket's charge stands. */
export type AlterationChargeState = 'paid' | 'due' | 'void';

/**
 * `void` when the charge no longer stands: its bill is gone, cancelled or
 * refunded, or its service line was cancelled or returned in full; `due`
 * while the bill still has money owed; else `paid`. A void charge blocks
 * collection (a manager may waive it); a due one waits for the payment.
 */
export function alterationChargeState(
  bill:
    | {
        status: string;
        paymentStatus: string;
        balanceDue: unknown;
        items: unknown;
      }
    | null
    | undefined,
  chargeItemId: string,
  returnedQty: number,
): AlterationChargeState {
  if (
    !bill ||
    bill.status === 'cancelled' ||
    bill.status === 'refunded' ||
    bill.paymentStatus === 'refunded'
  ) {
    return 'void';
  }
  const line = liveLine(bill.items, chargeItemId);
  if (!line) return 'void';
  const qty = typeof line.quantity === 'number' ? line.quantity : 1;
  if (returnedQty >= qty) return 'void';
  return roundMoney(Number(bill.balanceDue) || 0) > 0.004 ? 'due' : 'paid';
}
