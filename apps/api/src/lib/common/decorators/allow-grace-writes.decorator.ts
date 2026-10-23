import { SetMetadata } from '@nestjs/common';

export const ALLOW_GRACE_WRITES_KEY = 'allow_grace_writes';

/** What `@AllowGraceWrites` stores: `true`, or `'after-lapse'`. */
export type AllowGraceWritesMode = true | 'after-lapse';

/**
 * Lets a write through `FeatureAccessGuard` while the business's feature grace
 * period has made extras read-only (`FEATURE_GRACE_READONLY`).
 *
 * Only for writes that are not paid work on the tenant's behalf: clocking in
 * and out records attendance, and blocking it would leave wrong hours behind
 * (team-brief §3.1, PRD 11 amendment 11). The feature must still be enabled.
 *
 * `{ afterLapse: true }` (pricing v3 §3.7): also while the grace window is
 * open after the plan stopped granting the feature, even a plan-only one,
 * which grace otherwise never opens. Clock-out uses it so nobody is left
 * clocked in by a downgrade; clock-in does not.
 */
export const AllowGraceWrites = (opts: { afterLapse?: boolean } = {}) =>
  SetMetadata<string, AllowGraceWritesMode>(
    ALLOW_GRACE_WRITES_KEY,
    opts.afterLapse ? 'after-lapse' : true,
  );
