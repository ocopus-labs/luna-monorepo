// CH-10: OrderService.trustedCaptureAt, its conditions named. CH-FX2: an
// unreadable time is untrusted.
import { OFFLINE_SYNC_LIMITS } from '@ocopus/domain';
import type { OfflineContext } from 'src/lib/sync/offline-context';

/** Captured online, or on a clock the device itself flagged. */
function capturedOnline(offline: OfflineContext): boolean {
  return offline.online || offline.flags.has('clock_suspect');
}

/**
 * Inside the grant (less the clock tolerance) and not in the future.
 * CH-FX2: an unreadable capture or grant time (Invalid Date) is untrusted;
 * the sync envelope already refuses an unparsable `capturedAt`, so this is
 * the last line, not the only one.
 */
function insideGrant(offline: OfflineContext): boolean {
  if (!offline.grant) return false;
  const tolerance = OFFLINE_SYNC_LIMITS.clockToleranceMs;
  const at = offline.capturedAt?.getTime();
  const issued = offline.grant.issuedAt?.getTime();
  if (!Number.isFinite(at) || !Number.isFinite(issued)) return false;
  if (at < issued - tolerance) return false;
  return at <= Date.now() + tolerance;
}

/**
 * The offline capture time when the server can trust it, else null:
 * captured online, a suspect clock, or a time outside the grant or in the
 * future. A device clock must never pick an older, lower rate.
 */
export function trustedCaptureAt(
  offline: OfflineContext | undefined,
): Date | null {
  if (!offline || capturedOnline(offline)) return null;
  return insideGrant(offline) ? offline.capturedAt : null;
}
