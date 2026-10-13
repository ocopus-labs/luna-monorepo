/**
 * A registered device was revoked (TAURI-03). Every gateway drops the
 * device's sockets (room `device:<id>`, across instances through the Redis
 * adapter) so a revoked till stops receiving orders immediately.
 */
export const DEVICE_REVOKED_EVENT = 'device.revoked';

export class DeviceRevokedEvent {
  constructor(
    public readonly deviceId: string,
    /** The business of a shared device; null for a personal one. */
    public readonly businessId: string | null,
  ) {}
}
