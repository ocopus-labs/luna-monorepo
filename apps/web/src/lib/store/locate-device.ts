/**
 * "Use my location" moved to `@ocopus/ui/maps` (MAP-2) so `PinPicker` and
 * `LocationField` share it with the store; this path stays for its callers.
 */
export {
  locateDevice,
  locateFailureMessage,
  type LocateFailure,
  type LocateResult,
} from '@ocopus/ui/maps';
