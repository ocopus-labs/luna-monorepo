// CH-5b: the audit details a status change records both on the order's own
// trail and in the audit log.
import type {
  StatusPlan,
  StatusRequest,
  StatusStep,
} from '../interfaces/order-status.interface';

/** QA P0-1: why this status, when it isn't what was asked for. */
export const requestedDetail = (step: StatusStep) =>
  step.plan.target !== step.req.dto.status
    ? { requested: step.req.dto.status }
    : {};

export const closeUnpaidDetail = (plan: StatusPlan) =>
  plan.closeUnpaidDue !== null
    ? { closedUnpaid: true, balanceDue: plan.closeUnpaidDue }
    : {};

export const settledTrigger = (req: StatusRequest) =>
  req.settledClose ? { trigger: 'settled' } : {};
