import type { GlobalPrefixOptions } from '@nestjs/common/interfaces';

/**
 * The API's global route prefix and the routes served outside it. Shared by
 * `main.ts`, the OpenAPI export (`src/openapi/`) and the capability manifest
 * generator (`tools/capabilities`), so all three agree on every served path.
 *
 * Better Auth's handlers and the payment webhooks are excluded: both the
 * platform-level routes and the per-business variants
 * (/webhook/<provider>/:businessId), so they are not accidentally served under
 * /api/v1. Health probes stay at the root for the load balancer.
 */
export const GLOBAL_PREFIX = 'api/v1';

export const GLOBAL_PREFIX_OPTIONS = {
  exclude: [
    'webhook/dodo',
    'webhook/razorpay',
    'webhook/razorpay/(.*)',
    'webhook/stripe',
    'webhook/stripe/(.*)',
    'health',
    'health/(.*)',
    'api/auth/(.*)',
    'api/customer-auth/(.*)',
  ],
} satisfies GlobalPrefixOptions;
