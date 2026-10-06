import type { Column, Row, RowData, Table } from '@tanstack/table-core';
import { EXPAND_COLUMN_ID, SELECT_COLUMN_ID } from './create-data-table.svelte';

/**
 * CSV export of what the user is looking at (RFC 4180): the visible columns
 * in their current order, the rows of the current view (or the selection),
 * and each column's `meta.exportValue` text. Money must be passed as the
 * exact decimal string; nothing here parses or rounds numbers.
 */

/** Quote a field when it holds a comma, quote, CR or LF; double inner quotes. */
export function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map(csvField).join(',')).join('\r\n');
}

function exportColumns<T extends RowData>(table: Table<T>): Column<T>[] {
  return table
    .getVisibleLeafColumns()
    .filter(
      (c) =>
        c.id !== SELECT_COLUMN_ID &&
        c.id !== EXPAND_COLUMN_ID &&
        c.columnDef.meta?.exportValue !== false,
    );
}

function headerText<T extends RowData>(column: Column<T>): string {
  const header = column.columnDef.header;
  return column.columnDef.meta?.label ?? (typeof header === 'string' ? header : column.id);
}

function cellText<T extends RowData>(column: Column<T>, row: T, tableRow?: Row<T>): string {
  const fn = column.columnDef.meta?.exportValue;
  if (typeof fn === 'function') return fn(row);
  const value = tableRow ? tableRow.getValue(column.id) : undefined;
  return value === null || value === undefined ? '' : String(value);
}

export interface ExportOptions<T> {
  /** Export these rows (e.g. the selection) instead of the current view. */
  readonly rows?: readonly T[];
}

/** The table's current view (or `rows`) as CSV text. */
export function exportTableCsv<T extends RowData>(
  table: Table<T>,
  options: ExportOptions<T> = {},
): string {
  const columns = exportColumns(table);
  const header = columns.map(headerText);
  const body = options.rows
    ? options.rows.map((row) => columns.map((c) => cellText(c, row)))
    : table
        .getRowModel()
        .rows.filter((r) => !r.getIsGrouped())
        .map((r) => columns.map((c) => cellText(c, r.original, r)));
  return toCsv([header, ...body]);
}

/** Save CSV text as a file (browser only); UTF-8 with a BOM so Excel reads ₹. */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
