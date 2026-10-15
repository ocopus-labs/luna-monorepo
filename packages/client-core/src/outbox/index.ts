/**
 * The offline write outbox (OFF-03b, offline-write-brief §3): capture,
 * durable store, replayer, echo suppression. Built by the native shells'
 * write path on shared devices only (W11); OFF-04's POS and KDS flows call
 * `outbox.capture(...)` and read `replayer.status`.
 */
export * from './ids';
export * from './store';
export * from './outbox';
export * from './replayer';
export * from './echo';
export * from './transport';
export * from './runtime';
export * from './documents';
export * from './indicator';
export * from './caps';
