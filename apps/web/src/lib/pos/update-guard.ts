/**
 * When the till must not reload for an update (pwa-brief §5.2, PWA-09): a
 * sale on the ticket, a payment open, or an offline replay syncing (none
 * yet: FND §10's queue isn't built, so `syncing` is always false today).
 */
export function posDefersUpdate(state: {
  cartLines: number;
  paymentOpen: boolean;
  syncing: boolean;
}): boolean {
  return state.cartLines > 0 || state.paymentOpen || state.syncing;
}
