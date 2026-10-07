import { STORAGE_KEYS, readStored, removeStored, writeStored, type StorageAreas } from '../storage/registry';

/** Device preferences for the Tables area (tables-brief §12). No guest data is ever stored here (TBL-FR-40). */

export type FloorView = 'plan' | 'cards';
export type TablesSort = 'number' | 'seated' | 'bill';
export type ReservationsView = 'list' | 'timeline';

/** The device's chosen floor view, or the default: cards below 640 px (D3), plan from 640. */
export function readFloorView(a: StorageAreas, width: number): FloorView {
  const v = readStored<unknown>(a, STORAGE_KEYS.tablesView);
  if (v === 'plan' || v === 'cards') return v;
  return width < 640 ? 'cards' : 'plan';
}
export const writeFloorView = (a: StorageAreas, v: FloorView) => writeStored(a, STORAGE_KEYS.tablesView, v);

export function readTablesSection(a: StorageAreas): string | null {
  const v = readStored<unknown>(a, STORAGE_KEYS.tablesSection);
  return typeof v === 'string' ? v : null;
}
export const writeTablesSection = (a: StorageAreas, v: string) => writeStored(a, STORAGE_KEYS.tablesSection, v);

export function readTablesSort(a: StorageAreas): TablesSort {
  const v = readStored<unknown>(a, STORAGE_KEYS.tablesSort);
  return v === 'seated' || v === 'bill' ? v : 'number';
}
export function writeTablesSort(a: StorageAreas, v: TablesSort): void {
  if (v === 'number') removeStored(a, STORAGE_KEYS.tablesSort);
  else writeStored(a, STORAGE_KEYS.tablesSort, v);
}

export function readReservationsView(a: StorageAreas): ReservationsView {
  return readStored<unknown>(a, STORAGE_KEYS.reservationsView) === 'timeline' ? 'timeline' : 'list';
}
export function writeReservationsView(a: StorageAreas, v: ReservationsView): void {
  if (v === 'list') removeStored(a, STORAGE_KEYS.reservationsView);
  else writeStored(a, STORAGE_KEYS.reservationsView, v);
}
