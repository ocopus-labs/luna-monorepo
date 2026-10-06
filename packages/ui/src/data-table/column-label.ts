import type { Column } from '@tanstack/table-core';
import './types';

/** A column's human name: `meta.label`, else a string header, else its id. */
export function columnLabel<T>(column: Column<T, unknown>): string {
  const header = column.columnDef.header;
  return column.columnDef.meta?.label ?? (typeof header === 'string' ? header : column.id);
}
