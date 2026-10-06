export type { SetupCapabilities } from '@ocopus/domain';

export type SetupMode =
  { kind: 'new' } | { kind: 'franchise'; franchise: { id: string; name: string; slug: string } };

export type SetupGate =
  /** At the plan's location limit (ONB-FR-02). */
  | { kind: 'limit'; count: number; limit: number }
  /** Franchise mode, caller isn't its owner (ONB-FR-01). */
  | { kind: 'not-franchise-owner'; franchiseSlug: string | null }
  /** Resume link for a business the caller can't set up (PRD 02 §9 edge case 10). */
  | { kind: 'not-yours' };
