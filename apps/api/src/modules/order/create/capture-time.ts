// CH-10: OrderService.trustedCaptureAt, unchanged, its conditions named.
import { OFFLINE_SYNC_LIMITS } from '@ocopus/domain';
import type { OfflineContext } from 'src/lib/sync/offline-context';

/** Captured online, or on a clock the device itself flagged. */
function capturedOnline(offline: OfflineContext): boolean {
  return offline.online || offline.flags.has('clock_suspect');
}

/** Inside the grant (less the clock tolerance) and not in the future. */
function insideGrant(offline: OfflineContext): boolean {
  if (!offline.grant) return false;
  const tolerance = OFFLINE_SYNC_LIMITS.clockToleranceMs;
  const at = offline.capturedAt.getTime();
  if (at < offline.grant.issuedAt.getTime() - tolerance) return false;
  // Written as "not after" so an unreadable time passes, as before.
  return !(at > Date.now() + tolerance);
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
