/**
 * The shared reporting library (analytics-brief §7.1): one definition of
 * sales, operational order figures and comparisons, used by analytics, the
 * home, orders/stats, inventory variance and the account rollup. Utilities
 * only (no `@Injectable`); every function takes the raw client and an
 * explicit restaurant scope.
 */
export * from './sql';
export * from './sales';
export * from './orders';
export * from './compare';
export * from './range';
export * from './trends';
export * from './rollup';
export * from './register';
export * from './salespeople';
export * from './rollup-rebuild';
export * from './retail';
export * from './retail-math';
