// CH-6b: which unique index a failed create transaction hit, so each clash
// gets its own answer instead of one generic conflict.
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { uniqueIndexOf } from 'src/lib/common';

/**
 * - `request_key`: the order's idempotency key (a concurrent send won).
 * - `app_order`: the app's order id (AG-02, another till keyed it in).
 * - `client_id`: an id a device minted: the order, its tracking token, an
 *   instant-sale payment's id or key.
 * - `minted_number`: a random number the server minted (order, payment).
 * - `coupon`: the one live coupon per order.
 * - `command`: the offline command itself (a concurrent copy committed).
 * - `unknown`: no index name (an older error shape): the CH-6 answers.
 * - `other`: a named index nothing here can explain: rethrown.
 */
export type CreateClash =
  | 'request_key'
  | 'app_order'
  | 'client_id'
  | 'minted_number'
  | 'coupon'
  | 'command'
  | 'unknown'
  | 'other';

const CLASH_BY_INDEX: Record<string, CreateClash> = {
  orders_business_id_idempotency_key_key: 'request_key',
  orders_business_id_channel_external_order_id_key: 'app_order',
  orders_pkey: 'client_id',
  orders_tracking_token_key: 'client_id',
  payments_pkey: 'client_id',
  payments_business_id_idempotency_key_key: 'client_id',
  orders_order_number_key: 'minted_number',
  payments_payment_number_key: 'minted_number',
  coupon_redemptions_order_id_live_key: 'coupon',
  sync_commands_pkey: 'command',
};

/**
 * A database not yet through the FND-1b rename still names the tenant
 * column `restaurant_id` in its index names: read them as the same index.
 */
const currentIndexName = (index: string) =>
  index.replace(/_restaurant_id_/g, '_business_id_');

/** The kind of unique clash; call only on a unique violation. */
export function createClashOf(error: unknown): CreateClash {
  const index = uniqueIndexOf(error);
  if (!index) return 'unknown';
  return CLASH_BY_INDEX[currentIndexName(index)] ?? 'other';
}

/** How many times a create is tried when a minted number clashes. */
export const MINTED_NUMBER_ATTEMPTS = 3;

/** Every attempt drew a number already taken (in practice, never). */
export function orderNumberUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'ORDER_NUMBER_UNAVAILABLE',
    message: "This order couldn't be given a number. Send it again.",
  });
}

/** The order already carries a live coupon (the partial unique index). */
export function couponAlreadyOnOrder(): ConflictException {
  return new ConflictException({
    code: 'COUPON_ONE_PER_ORDER',
    message: 'Only one coupon can be applied per order.',
  });
}
