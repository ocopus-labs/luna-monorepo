import type { RowData } from '@tanstack/table-core';

/**
 * Column filter kinds the toolbar can render. Values in table state:
 * - `text`: string
 * - `select`: string
 * - `multi-select`: string[]
 * - `number-range`: [min | undefined, max | undefined] (numbers)
 * - `date-range`: [from | undefined, to | undefined] (`YYYY-MM-DD` date keys)
 * - `boolean`: boolean
 */
export type ColumnFilterKind =
  'text' | 'select' | 'multi-select' | 'number-range' | 'date-range' | 'boolean';

export interface FilterOption {
  readonly value: string;
  readonly label: string;
}

export type ColumnFilterConfig =
  | { readonly type: 'text'; readonly placeholder?: string }
  | {
      readonly type: 'select';
      readonly options: readonly FilterOption[];
      readonly allLabel?: string;
    }
  | { readonly type: 'multi-select'; readonly options: readonly FilterOption[] }
  | { readonly type: 'number-range' }
  | { readonly type: 'date-range' }
  | {
      readonly type: 'boolean';
      readonly trueLabel?: string;
      readonly falseLabel?: string;
      readonly anyLabel?: string;
    };

declare module '@tanstack/table-core' {
  // Declaration merging: the generics must match table-core's declaration.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    /** Human label for menus, the CSV header and announcements (defaults to the header string or id). */
    label?: string;
    /** Cell alignment; numeric columns default to `end`. */
    align?: 'start' | 'center' | 'end';
    /** Right-aligned tabular figures in header and cells. */
    numeric?: boolean;
    /** Render a filter control for this column in the toolbar. */
    filter?: ColumnFilterConfig;
    /** The column whose cell links to the row's `rowHref` (default: first data column). */
    primary?: boolean;
    /** Text for CSV export (money: pass the exact decimal string). `false` leaves it out. */
    exportValue?: ((row: TData) => string) | false;
    /** Extra classes for this column's header and cells. */
    headerClass?: string;
    cellClass?: string;
    /** Hide this column below `sm` (the table still scrolls sideways). */
    hideOnMobile?: boolean;
  }
}

/** The section-state shape the app uses, without importing client-core. */
export type DataTableStatus = 'loading' | 'error' | 'empty' | 'data';

export type Density = 'comfortable' | 'compact';
