import { uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { AlterationsAccess } from '$lib/alterations/access';

/**
 * RX-49: Operations › Alterations, read from the caller's evaluated
 * capability set (`alterations.*`). STAFF take garments in, move them and
 * hand them back; cancelling is MANAGER+; the accountant reads.
 */
export function alterationsAccess(set: UiCapabilitySet): AlterationsAccess {
  const caps = uiCapabilities(set);
  const read = caps.result('alterations.read');
  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    create: caps.allowed('alterations.create'),
    update: caps.allowed('alterations.update'),
    move: caps.allowed('alterations.move'),
    collect: caps.allowed('alterations.collect'),
    cancel: caps.allowed('alterations.cancel'),
    canEnableFeature: caps.allowed('business.features.enable'),
  };
}
