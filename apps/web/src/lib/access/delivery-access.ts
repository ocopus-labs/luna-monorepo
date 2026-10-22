import type { BusinessContext } from '@ocopus/client-core';
import { uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { DeliveryAccess } from '$lib/delivery/access';

/**
 * What the caller may do in Delivery (delivery-brief §2, CX6), read from the
 * caller's evaluated capability set (`delivery.*`), so every control matches
 * the API's role floors: STAFF read the board, drivers, zones and bands, move
 * deliveries along and share the rider link; MANAGER+ also assign, reassign
 * and edit drivers, zones and bands. ACCOUNTANT gets none (forbidden).
 */
export function deliveryAccess(context: BusinessContext, set: UiCapabilitySet): DeliveryAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;
  const board = caps.result('delivery.board');
  const statusWrite = caps.result('delivery.status');
  const graceReadOnly =
    board.allowed && !statusWrite.allowed && statusWrite.reason === 'grace_readonly';
  const assign = allowed('delivery.assign');
  return {
    read: board.allowed,
    reason: board.allowed ? null : board.reason,
    role: context.role,
    graceReadOnly,
    assign,
    reassign: allowed('delivery.reassign'),
    advance: statusWrite.allowed,
    riderLink: allowed('delivery.riderLink'),
    drivers: {
      read: allowed('delivery.drivers.list'),
      create: allowed('delivery.drivers.create'),
      edit: allowed('delivery.drivers.edit'),
    },
    zones: {
      read: allowed('delivery.zones.list'),
      create: allowed('delivery.zones.create'),
      edit: allowed('delivery.zones.edit'),
    },
    bands: {
      read: allowed('delivery.bands.list'),
      save: allowed('delivery.bands.save'),
    },
    // Money on the board (fees) follows the manager floor: STAFF see only
    // what a rider must collect at the door (staff-sees-only-accessible).
    money: assign,
    settings: allowed('settings.delivery.read'),
  };
}
