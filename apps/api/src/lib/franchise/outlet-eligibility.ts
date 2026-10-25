import { ConflictException } from '@nestjs/common';

/**
 * RX-35 (franchise-plan §2.2): a business may join a brand, or change owner,
 * only while it is a live business: not deleted (which includes the 30-day
 * closing state, compliance PR-3), not closing, not suspended by the
 * platform. `OUTLET_NOT_ELIGIBLE` otherwise.
 */
export function outletEligible(b: {
  status: string;
  closingRequestedAt?: Date | null;
}): boolean {
  return (
    b.status !== 'deleted' && b.status !== 'suspended' && !b.closingRequestedAt
  );
}

export function assertOutletEligible(b: {
  status: string;
  closingRequestedAt?: Date | null;
}): void {
  if (outletEligible(b)) return;
  throw new ConflictException({
    code: 'OUTLET_NOT_ELIGIBLE',
    message:
      "A deleted, closing or suspended business can't join a brand or change owner.",
  });
}
