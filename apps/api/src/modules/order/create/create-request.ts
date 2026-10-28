// CH-6: what a create request implies (its idempotency fingerprint, an
// instant sale, an offline capture), worked out before any read.
import { BadRequestException } from '@nestjs/common';
import { requestFingerprint } from 'src/lib/common';
import { withoutVoucherCodes } from 'src/lib/stored-value';
import type { InstantSaleSettle } from 'src/lib/orders/instant-sale';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type {
  CreateOrderDeps,
  CreateOrderInput,
  CreateRequest,
} from '../interfaces/order-create.interface';

/**
 * ORD-1: a `service` order is an appointment's checkout, stamped by the
 * appointment service only. A body naming it (a till, a sync replay) would
 * file a kitchen-less order outside any appointment.
 */
function assertNotStrayServiceOrder(input: CreateOrderInput): void {
  if (input.dto.orderType !== 'service') return;
  if (input.options?.orderSource === 'appointment') return;
  throw new BadRequestException(
    'Service orders are created by checking out an appointment.',
  );
}

/** ORD-3: an instant sale moves money, so a retry must be recognisable. */
function assertInstantSaleKeyed(
  settle: InstantSaleSettle | undefined,
  idempotencyKey: string | undefined,
): void {
  if (!settle || idempotencyKey) return;
  throw new BadRequestException({
    code: 'IDEMPOTENCY_KEY_REQUIRED',
    message:
      'A sale paid as it is rung up needs an idempotencyKey, resent unchanged on every retry.',
  });
}

/**
 * Captured offline (not online through the same outbox): the commit-and-
 * flag rules apply. A command captured online gets the online rules.
 */
const capturedOffline = (offline: OfflineContext | undefined): boolean =>
  !!offline && !offline.online;

export function buildCreateRequest(input: CreateOrderInput): CreateRequest {
  assertNotStrayServiceOrder(input);
  // Idempotent retry (BE-01): answered before anything else (order limit,
  // menu prices), so a retry of an order that already went through returns
  // it even if the menu or the limit changed since.
  const idempotencyKey = input.dto.idempotencyKey;
  // RX-48: a voucher code is fingerprinted as its salted hash only.
  const fingerprint = idempotencyKey
    ? requestFingerprint(withoutVoucherCodes(input.businessId, input.dto))
    : null;
  const settle: InstantSaleSettle | undefined = input.dto.settle;
  assertInstantSaleKeyed(settle, idempotencyKey);
  const offline = input.options?.offline;
  return {
    ...input,
    idempotencyKey,
    fingerprint,
    settle,
    offline,
    lenient: capturedOffline(offline),
    now: new Date(),
  };
}

/**
 * CH-6b: when the sale happened, for the tax rules (TAX-1) and the schemes
 * (RX-21) alike: a trusted offline capture (OFF-05a), else this create's
 * own clock reading. One date, so the two never straddle a boundary.
 */
export const saleTimeOf = (
  req: CreateRequest,
  deps: Pick<CreateOrderDeps, 'trustedCaptureAt'>,
): Date => deps.trustedCaptureAt(req.offline) ?? req.now;
