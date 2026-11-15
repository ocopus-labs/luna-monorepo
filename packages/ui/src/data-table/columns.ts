import type { ColumnDef } from '@tanstack/table-core';
import { m } from '@ocopus/i18n/messages';
import { renderComponent } from './render';
import RowActions, { type RowAction } from './RowActions.svelte';
import Cell from '../page/Cell.svelte';
import { toNumber } from '../page/format';
import './types';

export type { RowAction };

export const ACTIONS_COLUMN_ID = '__actions';

/**
 * A row actions column: a "more" menu per row, never sortable, hidden from
 * export. `label` names the row in the button ("Actions for Masala dosa").
 */
export function actionsColumn<T>(options: {
  actions: (row: T) => readonly RowAction[];
  label: (row: T) => string;
}): ColumnDef<T> {
  return {
    id: ACTIONS_COLUMN_ID,
    header: () => '',
    size: 56,
    enableSorting: false,
    enableHiding: false,
    enableResizing: false,
    enableColumnFilter: false,
    enableGlobalFilter: false,
    enableGrouping: false,
    enablePinning: false,
    meta: {
      // A getter, so the word follows a language change.
      get label() {
        return m.ui_datatable_actions();
      },
      align: 'end',
      exportValue: false,
      // The menu button's 44 px hit area reaches 4 px past it: keep it inside
      // the table so the last column never scrolls the table sideways.
      cellClass: 'last:pr-1',
      headerClass: 'last:pr-1',
    },
    cell: ({ row }) =>
      renderComponent(RowActions, {
        actions: options.actions(row.original),
        label: options.label(row.original),
      }),
  };
}

// ── v2 figure columns (UI-2, archetypes.md §4) ───────────────────────────
// One value and at most one muted sub-line per cell, figures right-aligned
// in tabular digits, zeros quiet ("—", read as "none"). Sorting uses the
// raw number; CSV export the exact decimal string.

interface FigureColumnOptions<T> {
  id: string;
  header: string;
  /** The muted line under the value ("2 POs · 1 late"); `null` for none. */
  sub?: (row: T) => string | null | undefined;
  /** Colour the value when it is the exception (past due). */
  tone?: (row: T) => 'default' | 'warning' | 'destructive' | 'success';
  /** Extra column-def fields (size, enableSorting, meta.hideOnMobile, …). */
  def?: Partial<ColumnDef<T>>;
}

/** Sort key of a figure: the number, or 0 for no figure. */
const numberOf = (v: number | string | null | undefined): number => toNumber(v) ?? 0;

/**
 * A money column in the outlet's own currency: whole units, never compact
 * (`₹74,02,044`), zero quiet. `currency` is a getter-friendly function so a
 * column follows the business it shows.
 */
export function moneyColumn<T>(
  options: FigureColumnOptions<T> & {
    amount: (row: T) => number | string | null | undefined;
    currency: (row: T) => string;
  },
): ColumnDef<T> {
  const { id, header, amount, currency, sub, tone, def } = options;
  return {
    id,
    header,
    accessorFn: (row) => numberOf(amount(row)),
    ...def,
    meta: {
      label: header,
      numeric: true,
      exportValue: (row: T) => String(amount(row) ?? ''),
      ...def?.meta,
    },
    cell: ({ row }) =>
      renderComponent(Cell, {
        amount: amount(row.original) ?? null,
        currency: currency(row.original),
        sub: sub?.(row.original) ?? null,
        tone: tone?.(row.original) ?? 'default',
      }),
  };
}

/** A count column ("38 pcs"): en-IN digits, right-aligned, zero quiet. */
export function countColumn<T>(
  options: FigureColumnOptions<T> & {
    count: (row: T) => number | string | null | undefined;
    unit?: string;
  },
): ColumnDef<T> {
  const { id, header, count, unit, sub, tone, def } = options;
  return {
    id,
    header,
    accessorFn: (row) => numberOf(count(row)),
    ...def,
    meta: { label: header, numeric: true, ...def?.meta },
    cell: ({ row }) =>
      renderComponent(Cell, {
        count: count(row.original) ?? null,
        unit,
        sub: sub?.(row.original) ?? null,
        tone: tone?.(row.original) ?? 'default',
      }),
  };
}

/** A text column with an optional sub-line and an exceptions-only `tag` ("Hidden from the POS"). */
export function textColumn<T>(
  options: Omit<FigureColumnOptions<T>, 'tone'> & {
    value: (row: T) => string | null | undefined;
    tag?: (row: T) => string | null | undefined;
    /** The record's name column (bold, the row link, sticky with `stickyFirstColumn`). */
    primary?: boolean;
    /** Long values wrap instead of widening the column (see `Cell` `wrap`). */
    wrap?: boolean;
  },
): ColumnDef<T> {
  const { id, header, value, sub, tag, primary = false, wrap = false, def } = options;
  return {
    id,
    header,
    accessorFn: (row) => value(row) ?? '',
    ...def,
    meta: { label: header, primary, ...def?.meta },
    cell: ({ row }) =>
      renderComponent(Cell, {
        value: value(row.original) ?? null,
        sub: sub?.(row.original) ?? null,
        tag: tag?.(row.original) ?? null,
        strong: primary,
        wrap,
      }),
  };
}
