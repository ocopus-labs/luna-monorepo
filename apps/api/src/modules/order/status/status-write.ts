// CH-5b: the conditional status write. It matches only the status the rules
// were checked against, so a change that slipped in is a 409, never a
// silent overwrite.
import { ConflictException } from '@nestjs/common';
import type {
  StatusStep,
  Tx,
  WrittenStatusStep,
} from '../interfaces/order-status.interface';
import { isAccept } from './status-facts';

const completionTime = (step: StatusStep) =>
  step.plan.target === 'completed' ? { actualCompletionTime: new Date() } : {};

/**
 * PUSH-05: the acceptor gets "Order ready" (E3) for a QR order. Keyed on the
 * transition, so accept, PATCH …/status and the MCP tool all record it; a
 * public cancel has no staff actor.
 */
function acceptedBy(step: StatusStep) {
  const userId = step.req.auditUserId;
  return isAccept(step.req, step.existing) && userId
    ? { acceptedById: userId }
    : {};
}

/** QA P2-12: the ETA staff gave on accept, for the tracker. */
function acceptEta(step: StatusStep) {
  const minutes = step.req.opts.estimatedMinutes;
  if (!isAccept(step.req, step.existing) || !minutes) return {};
  return { estimatedCompletionTime: new Date(Date.now() + minutes * 60_000) };
}

export async function writeStatus(
  tx: Tx,
  step: WrittenStatusStep,
): Promise<void> {
  const { existing } = step;
  const written = await tx.order.updateMany({
    where: {
      id: step.req.orderId,
      businessId: step.req.businessId,
      status: existing.status,
    },
    data: {
      status: step.writtenStatus,
      items: existing.items as unknown as object[],
      timestamps: existing.timestamps as unknown as object,
      auditTrail: existing.auditTrail as unknown as object[],
      ...completionTime(step),
      ...acceptedBy(step),
      ...acceptEta(step),
    },
  });
  if (written.count !== 1) {
    throw new ConflictException(
      'This order was changed by someone else. Refresh and try again.',
    );
  }
}
