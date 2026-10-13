import type { CapabilityReason } from '@ocopus/domain/browser';

/** The assistant gate, as plain data from the server (PRD 15 AI-FR-01). */
export interface AssistantAccess {
  readonly allowed: boolean;
  readonly reason: CapabilityReason | null;
  /** Owner-ish: sees "Turn on in Features", "See plans", "Update billing". */
  readonly canManage: boolean;
  readonly role: string;
  readonly enabledFeatures: readonly string[];
}
