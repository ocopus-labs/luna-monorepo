import { ForbiddenException } from '@nestjs/common';
import { canDecidePendingOrder } from '@ocopus/domain';

export { canDecidePendingOrder };

/**
 * 403 for a caller who may not accept or reject a `pending_approval` order
 * (BE-29, BE-QR-04). The code keeps its historical name: online orders still
 * need a manager, table-QR dine-in orders need STAFF or above.
 */
export function approvalRequiresManager(): ForbiddenException {
  return new ForbiddenException({
    code: 'ORDER_APPROVAL_REQUIRES_MANAGER',
    message:
      'Your role can’t accept or reject this order. Ask a manager to decide it.',
  });
}
