import { SetMetadata } from '@nestjs/common';

export const ALLOW_GRACE_WRITES_KEY = 'allow_grace_writes';

/**
 * Lets a write through `FeatureAccessGuard` while the business's feature grace
 * period has made extras read-only (`FEATURE_GRACE_READONLY`).
 *
 * Only for writes that are not paid work on the tenant's behalf: clocking in
 * and out records attendance, and blocking it would leave wrong hours behind
 * (team-brief §3.1, PRD 11 amendment 11). The feature must still be enabled.
 */
export const AllowGraceWrites = () => SetMetadata(ALLOW_GRACE_WRITES_KEY, true);
