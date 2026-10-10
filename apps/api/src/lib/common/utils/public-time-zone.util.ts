import { isValidTimeZone } from './date.util';

/** The launch zone (India-only launch, decision 2026-10-06). */
export const PUBLIC_DEFAULT_TIME_ZONE = 'Asia/Kolkata';

/**
 * The zone a public screen (order board, trackers) shows clock times in:
 * the business's stored zone, or Asia/Kolkata when it is empty, invalid or
 * the schema default `UTC` (which almost always means "never set", D19).
 */
export function publicTimeZone(timezone: string | null | undefined): string {
  if (!timezone || timezone === 'UTC' || !isValidTimeZone(timezone)) {
    return PUBLIC_DEFAULT_TIME_ZONE;
  }
  return timezone;
}
