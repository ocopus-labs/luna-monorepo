/**
 * Branded entity ids (CH-14). Type-only: nothing here exists at runtime, and
 * every id is still a plain `string` on the wire and in the database.
 *
 * The brand is a *soft* (optional) one: a plain `string`, e.g. a route param
 * or a Prisma row's `id`, is accepted wherever a branded id is expected, so
 * callers and specs need no casts. What it does catch is mixing two kinds of
 * id: a value typed `OrderId` cannot be passed where a `BusinessId` is
 * expected, and the compiler says so.
 */
export type Brand<T, B extends string> = T & { readonly __brand?: B };

/** A `Business.id`, the tenant every scoped query filters on. */
export type BusinessId = Brand<string, 'BusinessId'>;

/** An `Order.id`. */
export type OrderId = Brand<string, 'OrderId'>;

/** A `Payment.id`. */
export type PaymentId = Brand<string, 'PaymentId'>;

/** A Better Auth `User.id` (staff, owners, platform admins). */
export type UserId = Brand<string, 'UserId'>;
