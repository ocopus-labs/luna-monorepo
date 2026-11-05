/**
 * "Use my location" (the guest store, MAP-2's `PinPicker` and `LocationField`).
 *
 * One high-accuracy request with a 10 s timeout failed almost every time on
 * laptops and desktops: they have no GPS, so the browser either times out or
 * reports the position unavailable. Ask for a quick precise fix first, then
 * fall back to the network-based position (Wi-Fi / IP), which those devices
 * can give. Denied permission is final, so it is never retried.
 */
import { m } from '@ocopus/i18n/messages';

export type LocateFailure = 'denied' | 'unavailable' | 'timeout' | 'insecure' | 'unsupported';

export type LocateResult =
  { ok: true; lat: number; lng: number; accuracy: number } | { ok: false; reason: LocateFailure };

type Geo = Pick<Geolocation, 'getCurrentPosition'>;

const PRECISE: PositionOptions = { enableHighAccuracy: true, timeout: 8_000, maximumAge: 60_000 };
const COARSE: PositionOptions = { enableHighAccuracy: false, timeout: 15_000, maximumAge: 600_000 };

// GeolocationPositionError codes; the constants are not on every runtime.
const PERMISSION_DENIED = 1;
const POSITION_UNAVAILABLE = 2;

function attempt(geo: Geo, options: PositionOptions): Promise<LocateResult> {
  return new Promise((resolve) => {
    geo.getCurrentPosition(
      (pos) =>
        resolve({
          ok: true,
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        }),
      (err) =>
        resolve({
          ok: false,
          reason:
            err.code === PERMISSION_DENIED
              ? 'denied'
              : err.code === POSITION_UNAVAILABLE
                ? 'unavailable'
                : 'timeout',
        }),
      options,
    );
  });
}

export async function locateDevice(
  geo: Geo | undefined = typeof navigator !== 'undefined' ? navigator.geolocation : undefined,
  secure: boolean = typeof window === 'undefined' || window.isSecureContext,
): Promise<LocateResult> {
  if (!secure) return { ok: false, reason: 'insecure' };
  if (!geo) return { ok: false, reason: 'unsupported' };
  const precise = await attempt(geo, PRECISE);
  if (precise.ok || precise.reason === 'denied') return precise;
  const coarse = await attempt(geo, COARSE);
  // Report the second failure unless it is less specific than the first.
  if (!coarse.ok && coarse.reason === 'timeout' && precise.reason === 'unavailable') return precise;
  return coarse;
}

export function locateFailureMessage(reason: LocateFailure): string {
  switch (reason) {
    case 'denied':
      return m.store_location_denied();
    case 'unavailable':
      return m.store_location_unavailable();
    case 'insecure':
    case 'unsupported':
      return m.store_location_unsupported();
    default:
      return m.store_location_failed();
  }
}
