import {
  STORAGE_KEYS,
  readStored,
  removeStored,
  writeStored,
  type StorageAreas,
} from '../storage/registry';

/** Device preferences for the orders area and the kitchen display (brief §9, §12). */

export type KdsTheme = 'dark' | 'light';
export type KdsTextSize = 'm' | 'l' | 'xl';
export type PendingView = 'table' | 'by-table';

export const readKdsTheme = (a: StorageAreas): KdsTheme =>
  readStored<unknown>(a, STORAGE_KEYS.kdsTheme) === 'light' ? 'light' : 'dark';
export function writeKdsTheme(a: StorageAreas, theme: KdsTheme): void {
  if (theme === 'dark') removeStored(a, STORAGE_KEYS.kdsTheme);
  else writeStored(a, STORAGE_KEYS.kdsTheme, theme);
}

/** The hall board's own theme, per device (dark unless set to light). */
export const readHallTheme = (a: StorageAreas): KdsTheme =>
  readStored<unknown>(a, STORAGE_KEYS.hallTheme) === 'light' ? 'light' : 'dark';
export function writeHallTheme(a: StorageAreas, theme: KdsTheme): void {
  if (theme === 'dark') removeStored(a, STORAGE_KEYS.hallTheme);
  else writeStored(a, STORAGE_KEYS.hallTheme, theme);
}

export function readKdsTextSize(a: StorageAreas): KdsTextSize | null {
  const v = readStored<unknown>(a, STORAGE_KEYS.kdsTextSize);
  return v === 'm' || v === 'l' || v === 'xl' ? v : null;
}
export function writeKdsTextSize(a: StorageAreas, size: KdsTextSize | null): void {
  if (size === null) removeStored(a, STORAGE_KEYS.kdsTextSize);
  else writeStored(a, STORAGE_KEYS.kdsTextSize, size);
}

/** Text size by screen when the device hasn't chosen: L on wide (TV) screens (brief §9.3). */
export function autoKdsTextSize(width: number): KdsTextSize {
  return width >= 1600 ? 'l' : 'm';
}

export const readFlag = (a: StorageAreas, key: keyof typeof STORAGE_KEYS): boolean =>
  readStored<unknown>(a, STORAGE_KEYS[key]) === true;
export function writeFlag(a: StorageAreas, key: keyof typeof STORAGE_KEYS, on: boolean): void {
  if (on) writeStored(a, STORAGE_KEYS[key], true);
  else removeStored(a, STORAGE_KEYS[key]);
}

export const readPendingView = (a: StorageAreas): PendingView =>
  readStored<unknown>(a, STORAGE_KEYS.ordersPendingView) === 'by-table' ? 'by-table' : 'table';
export function writePendingView(a: StorageAreas, view: PendingView): void {
  if (view === 'table') removeStored(a, STORAGE_KEYS.ordersPendingView);
  else writeStored(a, STORAGE_KEYS.ordersPendingView, view);
}
