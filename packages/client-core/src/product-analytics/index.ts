/**
 * Product analytics (PostHog plan §1.1–§1.5): the sanitiser every event
 * passes, the typed facade and the lite transport. Its own subpath
 * (`@ocopus/client-core/product-analytics`) so the app loads it only after
 * consent, never with the first screen.
 */
export * from './errors';
export * from './facade';
export * from './lite';
export * from './sanitize';
