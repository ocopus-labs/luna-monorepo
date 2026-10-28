import type { ColumnDef } from '@tanstack/table-core';
import { m } from '@ocopus/i18n/messages';
import { renderComponent } from './render';
import RowActions, { type RowAction } from './RowActions.svelte';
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
