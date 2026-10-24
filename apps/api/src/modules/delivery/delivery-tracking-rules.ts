// BND-3b: the pure tracking rules moved to src/lib/orders, where the guest
// order tracker (commerce) reads them without the delivery pack.
export * from 'src/lib/orders/delivery-tracking-rules';
