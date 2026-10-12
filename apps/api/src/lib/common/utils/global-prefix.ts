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
 *
 * Wildcards use path-to-regexp v8 syntax. `x/{*path}` is what Nest used to
 * auto-convert the legacy `x/(.*)` to (with a boot-time deprecation warning):
 * the braces make the wildcard optional, so it matches `/x` itself as well as
 * `/x/...`. `x/*path` would be narrower (at least one segment after `x/`).
 */
export const GLOBAL_PREFIX = 'api/v1';

export const GLOBAL_PREFIX_OPTIONS = {
  exclude: [
    'webhook/dodo',
    'webhook/razorpay',
    'webhook/razorpay/{*path}',
    'webhook/stripe',
    'webhook/stripe/{*path}',
    // Platform billing on Razorpay (BE-RZP-08). Not under webhook/razorpay:
    // that one's :businessId route would swallow it.
    'webhook/rzp-billing',
    // Meta WhatsApp Cloud API: delivery statuses and STOP (WA-04).
    'webhook/whatsapp',
    'health',
    'health/{*path}',
    'api/auth/{*path}',
    'api/customer-auth/{*path}',
  ],
} satisfies GlobalPrefixOptions;
