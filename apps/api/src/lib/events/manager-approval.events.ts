import type { RemoteApprovalStatus } from '@ocopus/domain';

/**
 * A remote approval request changed (BE-NAT-01): created, approved, denied,
 * cancelled or claimed. The order gateway relays it to the business room as
 * `approval:changed` with the id and status only: no discount, no amount,
 * no token. The till waiting on that id claims its token over HTTP; Owner
 * home refetches its inbox.
 */
export const MANAGER_APPROVAL_CHANGED_EVENT = 'manager_approval.changed';

export class ManagerApprovalChangedEvent {
  constructor(
    public readonly businessId: string,
    public readonly requestId: string,
    public readonly status: RemoteApprovalStatus | 'claimed',
  ) {}
}
