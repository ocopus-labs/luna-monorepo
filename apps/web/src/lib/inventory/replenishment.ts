import { ApiError, toPresentedError, type ReplenishmentSuggestion } from '@ocopus/client-core';
import type { ReplenishMode, ReplenishProblem, ReplenishSource } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/**
 * Screen helpers for Inventory › Reorder (RX-47): labels, quantities
 * without trailing zeros, grouping suggestions by where they come from, and
 * the lines a confirmation sends. The server decides every number; these
 * only arrange what it returned.
 */

/** "12", "1.25", in the item's display unit ("12 pc"). */
export function qtyText(qty: string | number, unit?: string | null): string {
  const n = Number(qty);
  const text = Number.isFinite(n)
    ? n.toLocaleString('en-IN', { maximumFractionDigits: 3 })
    : String(qty);
  return unit ? `${text} ${unit}` : text;
}

/**
 * A sales rate people can read (QA INV-7): "2.5 a day", "1.5 a week" or
 * "3.2 a month" rather than "0.107 a day": the largest unit in which at
 * least one sells, to one decimal.
 */
export function salesRateText(daily: string | number): string {
  const d = Number(daily);
  if (!Number.isFinite(d) || d <= 0) return m.inv_ro_per_day({ qty: '0' });
  const one = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 1 });
  if (d >= 1) return m.inv_ro_per_day({ qty: one(d) });
  if (d * 7 >= 1) return m.inv_ro_per_week({ qty: one(d * 7) });
  const month = d * 30;
  return m.inv_ro_per_month({ qty: month < 0.1 ? '<0.1' : one(month) });
}

export function modeLabel(mode: ReplenishMode | string): string {
  return mode === 'velocity' ? m.inv_ro_mode_velocity() : m.inv_ro_mode_fixed();
}

export function sourceLabel(source: ReplenishSource | string): string {
  return source === 'warehouse' ? m.inv_ro_source_warehouse() : m.inv_ro_source_supplier();
}

export function problemLabel(problem: ReplenishProblem | string | null | undefined): string | null {
  switch (problem) {
    case 'no_supplier':
      return m.inv_ro_problem_no_supplier();
    case 'warehouse_unavailable':
      return m.inv_ro_problem_warehouse_unavailable();
    case 'warehouse_not_stocked':
      return m.inv_ro_problem_warehouse_not_stocked();
    case 'unknown_unit':
      return m.inv_ro_problem_unknown_unit();
    default:
      return null;
  }
}

/** Whether a line can become a draft as it stands (a PO without a supplier still can). */
export function draftable(line: ReplenishmentSuggestion): boolean {
  return (
    Number(line.suggestedQty) > 0 &&
    line.problem !== 'warehouse_unavailable' &&
    line.problem !== 'warehouse_not_stocked' &&
    line.problem !== 'unknown_unit'
  );
}

export interface SuggestionGroup {
  /** `warehouse:<id>`, `supplier:<id>` or `supplier:` (no supplier yet). */
  key: string;
  source: ReplenishSource;
  title: string;
  lines: ReplenishmentSuggestion[];
}

/**
 * One group per document the confirmation would make: each warehouse (a
 * transfer request), each supplier (a draft PO), and "No supplier yet"
 * (one draft PO without one). Warehouses first, then suppliers by name,
 * then no supplier.
 */
export function groupSuggestions(lines: readonly ReplenishmentSuggestion[]): SuggestionGroup[] {
  const groups = new Map<string, SuggestionGroup>();
  for (const line of lines) {
    const source: ReplenishSource = line.source === 'warehouse' ? 'warehouse' : 'supplier';
    const party = source === 'warehouse' ? line.warehouse : line.supplier;
    const key = `${source}:${party?.id ?? ''}`;
    const title =
      source === 'warehouse'
        ? m.inv_ro_group_warehouse({ name: party?.name || m.inv_ro_unknown_warehouse() })
        : party
          ? m.inv_ro_group_supplier({ name: party.name })
          : m.inv_ro_group_no_supplier();
    const g = groups.get(key) ?? { key, source, title, lines: [] };
    g.lines.push(line);
    groups.set(key, g);
  }
  const rank = (g: SuggestionGroup) =>
    g.source === 'warehouse' ? 0 : g.key === 'supplier:' ? 2 : 1;
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));
}

/** Parse a typed quantity: a positive number with at most 3 decimals, else null. */
export function parseQty(input: string): number | null {
  const t = input.trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,3})?$/.test(t)) return null;
  const n = Number(t);
  return n > 0 && n <= 1_000_000 ? n : null;
}

/**
 * The lines a confirmation sends: every ticked, draftable suggestion with
 * its (possibly edited) quantity. Returns the item ids whose quantity is
 * invalid instead, so the screen can mark them.
 */
export function draftLines(
  lines: readonly ReplenishmentSuggestion[],
  picked: ReadonlySet<string>,
  edits: Readonly<Record<string, string>>,
): { lines: Array<{ inventoryItemId: string; qty: number }>; invalid: string[] } {
  const out: Array<{ inventoryItemId: string; qty: number }> = [];
  const invalid: string[] = [];
  for (const line of lines) {
    if (!picked.has(line.inventoryItemId) || !draftable(line)) continue;
    const typed = edits[line.inventoryItemId];
    const qty = typed === undefined ? Number(line.suggestedQty) : parseQty(typed);
    if (qty === null || !(qty > 0)) invalid.push(line.inventoryItemId);
    else out.push({ inventoryItemId: line.inventoryItemId, qty });
  }
  return { lines: out, invalid };
}

/** A draft group the API refused, in the UI language (its error code's sentence). */
export function draftFailure(f: { code: string; message: string }): string {
  return toPresentedError(new ApiError({ status: 409, code: f.code, message: f.message })).message;
}
