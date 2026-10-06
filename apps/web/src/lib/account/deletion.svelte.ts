/**
 * The pending account deletion as the shells show it (PRD 01 AUTH-FR-27).
 * The server's `deletionRequestedAt` (BE-12, loaded by the protected layout)
 * is the truth; until the API sends it, a request or cancel made in this tab
 * overrides it, so the banner still appears after the 202 (the PRD's stated
 * fallback).
 */
export interface PendingDeletion {
  readonly requestedAt: string;
  readonly scheduledFor: string;
}

const local = $state<{ set: boolean; value: PendingDeletion | null }>({ set: false, value: null });

export function rememberDeletion(value: PendingDeletion | null): void {
  local.set = true;
  local.value = value;
}

export function effectiveDeletion(
  server: PendingDeletion | null | undefined,
): PendingDeletion | null {
  return local.set ? local.value : (server ?? null);
}
