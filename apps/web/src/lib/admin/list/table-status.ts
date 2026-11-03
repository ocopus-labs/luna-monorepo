import type { DataTableStatus } from '@ocopus/ui';

/**
 * A list section's state as the shared `DataTable` takes it. `empty` stays
 * `data` so the table's own `empty` snippet decides first-run vs filtered.
 */
export function tableStatus(
  status: 'loading' | 'error' | 'empty' | 'ready' | string,
): DataTableStatus {
  return status === 'loading' ? 'loading' : status === 'error' ? 'error' : 'data';
}
