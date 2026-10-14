export type { paths, components, operations } from './schema';
export {
  ApiError,
  createApiClient,
  toApiError,
  unwrap,
  type ApiClient,
  type ApiClientOptions,
} from './client';
export type { ErrorCode } from '@ocopus/domain/browser';
export { READ_CACHE_SCHEMA_HASH } from './read-cache-version';

import type { components } from './schema';

/** A named schema from the contract, e.g. `Schema<'CreateOrderDto'>`. */
export type Schema<Name extends keyof components['schemas']> = components['schemas'][Name];
