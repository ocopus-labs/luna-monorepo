// CH-5b: what a status request implies (who it is audited as, whether it is
// a public cancel or a spam reject), worked out once before the lock.
import { isSpamReason } from 'src/lib/qr-abuse';
import type {
  StatusRequest,
  UpdateOrderStatusInput,
} from '../interfaces/order-status.interface';

type StatusFlags = Omit<
  StatusRequest,
  'auditUserId' | 'performer' | 'spamReject'
>;

/** Neither the customer, the sweep, a settle-close nor an auto-accept has a staff user. */
const noStaffUser = (f: StatusFlags): boolean =>
  f.publicCancel || f.settledClose || f.autoAccept;

/** The system made it: the sweep, a settle-close, an auto-accept, or the rider link. */
const systemPerforms = (f: StatusFlags): boolean =>
  f.expireUnpaid !== null ||
  f.settledClose ||
  f.autoAccept ||
  (f.deliveryMove !== null && !f.staffId);

function auditUserIdOf(f: StatusFlags): string | null {
  if (noStaffUser(f)) return null;
  if (f.deliveryMove) return f.staffId || null;
  return f.staffId;
}

function performerOf(f: StatusFlags): string {
  if (f.customerCancel) return 'customer';
  if (systemPerforms(f)) return 'system';
  return f.staffId;
}

export function buildStatusRequest(
  input: UpdateOrderStatusInput,
): StatusRequest {
  const opts = input.opts ?? {};
  const customerCancel = opts.customerCancel === true;
  const expireUnpaid = opts.expireUnpaid ?? null;
  const flags: StatusFlags = {
    ...input,
    opts,
    offline: opts.offline,
    settledClose: opts.settledClose === true,
    deliveryMove: opts.deliveryMove ?? null,
    autoAccept: opts.autoAccept === true,
    customerCancel,
    expireUnpaid,
    publicCancel: customerCancel || expireUnpaid !== null,
  };
  return {
    ...flags,
    auditUserId: auditUserIdOf(flags),
    performer: performerOf(flags),
    spamReject: opts.decision === 'reject' && isSpamReason(input.dto.reason),
  };
}
