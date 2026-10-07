import type { SoundState } from '@ocopus/client-core';

/**
 * App-wide approval state for managers (ORD-FR-49; decision 2026-10-07):
 * the server's count of orders waiting, for the nav badge, and the alert
 * sound's unlock state and mute, for the control on the Approval tab. Set
 * by `ApprovalAlerts` in the tenant layout; null while unknown.
 */
class ApprovalState {
  count = $state<number | null>(null);
  sound = $state<SoundState>('unsupported');
  muted = $state(false);
  unlock: () => Promise<void> = async () => {};
  toggleMute: () => void = () => {};
}

export const approvals = new ApprovalState();
