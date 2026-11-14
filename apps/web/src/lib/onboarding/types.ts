import type { BusinessKind } from '@ocopus/domain/browser';

export type { SetupCapabilities } from '@ocopus/domain/browser';

export type SetupMode =
  | { kind: 'new' }
  | {
      kind: 'franchise';
      franchise: { id: string; name: string; slug: string };
      /** ML-3: creating the brand's warehouse (`?kind=warehouse`); absent = a store. */
      businessKind?: BusinessKind;
    };

export type SetupGate =
  /** Franchise mode, caller isn't its owner (ONB-FR-01). */
  | { kind: 'not-franchise-owner'; franchiseSlug: string | null }
  /** Resume link for a business the caller can't set up (PRD 02 §9 edge case 10). */
  | { kind: 'not-yours' };
