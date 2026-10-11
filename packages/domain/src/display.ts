/**
 * The public order board (public-display-tracking-brief §4, PRD 19
 * PUB-FR-15..21): the per-business switch and ready window kept in
 * `Restaurant.settings.display`, and the one callable number shown on the
 * receipt, the tracker and the board.
 */

/** Ready-window choices offered in Settings (minutes, D4). */
export const DISPLAY_READY_WINDOW_CHOICES = [2, 3, 5, 10, 15, 30] as const;
export const DEFAULT_READY_WINDOW_MINUTES = 5;
export const MIN_READY_WINDOW_MINUTES = 1;
export const MAX_READY_WINDOW_MINUTES = 30;

export interface DisplaySettings {
  /** Anonymous callers get the board only when this is on (D1, default off). */
  readonly publicBoard: boolean;
  /** How long a ready order stays on the public board after `readyAt`. */
  readonly readyWindowMinutes: number;
}

/** `settings.display`, with defaults for anything missing or out of range. */
export function resolveDisplaySettings(settings: unknown): DisplaySettings {
  const s =
    settings && typeof settings === 'object'
      ? (settings as { display?: unknown }).display
      : undefined;
  const d = s && typeof s === 'object' ? (s as Record<string, unknown>) : {};
  const w = d.readyWindowMinutes;
  return {
    publicBoard: d.publicBoard === true,
    readyWindowMinutes:
      typeof w === 'number' &&
      Number.isInteger(w) &&
      w >= MIN_READY_WINDOW_MINUTES &&
      w <= MAX_READY_WINDOW_MINUTES
        ? w
        : DEFAULT_READY_WINDOW_MINUTES,
  };
}

/**
 * The number a customer listens for (D7): the daily number when the order has
 * one, else the last segment of the order number (`ORD-AB12-9F21` → `9F21`).
 */
export function orderCallNumber(
  orderNumber: string,
  dailyNumber?: number | null,
): string {
  if (typeof dailyNumber === 'number' && Number.isInteger(dailyNumber) && dailyNumber > 0) {
    return String(dailyNumber);
  }
  const parts = orderNumber.split('-').filter(Boolean);
  return parts.at(-1) ?? orderNumber;
}
