import { createApiClient, type ApiClient } from '@ocopus/contract';
import { APP_VERSION_HEADER, APP_WIRE_VERSION } from '@ocopus/domain/browser';

/**
 * The two API clients (PRD 00 `FND-FR-21`). Each route class uses only its
 * own: the staff client for staff/admin routes (401 → staff login with
 * `returnTo`), the customer client for the storefront (401 → customer sign-in
 * or guest state, never `/login`). Both send cookies, never cache, and time
 * out after 15 s by default (`FND-FR-37`).
 */

export type ClientKind = 'staff' | 'customer' | 'public';

export const DEFAULT_TIMEOUT_MS = 15_000;

export interface ClientPolicyOptions {
  /** API origin, e.g. `PUBLIC_API_BASE`; `''` means same origin (the dev proxy). */
  baseUrl: string;
  fetch?: (input: Request) => Promise<Response>;
  timeoutMs?: number;
  /** Called on any 401. Staff: go to `/login?returnTo=…&reason=session-expired`. */
  onUnauthorized?: (response: Response) => void;
  /** Called on a 503 `{ maintenance: true }` (`FND-FR-26`). */
  onMaintenance?: (response: Response) => void;
  headers?: Record<string, string>;
  /** `omit` for the public client; staff and customer clients send cookies. */
  credentials?: RequestCredentials;
}

export interface PolicyClient {
  readonly kind: ClientKind;
  readonly api: ApiClient;
}

async function isMaintenance(response: Response): Promise<boolean> {
  if (response.status !== 503) return false;
  try {
    const body: unknown = await response.clone().json();
    if (!body || typeof body !== 'object') return false;
    const b = body as {
      maintenance?: unknown;
      code?: unknown;
      details?: { maintenance?: unknown };
    };
    // Phase B sends `{ code: 'MAINTENANCE', details: { maintenance: true, until } }`.
    return b.maintenance === true || b.code === 'MAINTENANCE' || b.details?.maintenance === true;
  } catch {
    return false;
  }
}

function createPolicyClient(kind: ClientKind, options: ClientPolicyOptions): PolicyClient {
  const api = createApiClient({
    baseUrl: options.baseUrl,
    fetch: options.fetch,
    // CAT-9: the wire level this build speaks; below it `GET …/menu` masks
    // items sold by variant (an old till can't sell them at the item price).
    headers: { [APP_VERSION_HEADER]: String(APP_WIRE_VERSION), ...options.headers },
    credentials: options.credentials,
  });
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  api.use({
    onRequest({ request }) {
      if (timeoutMs <= 0) return request;
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]);
      return new Request(request, { signal });
    },
    async onResponse({ response }) {
      if (response.status === 401) options.onUnauthorized?.(response);
      else if (options.onMaintenance && (await isMaintenance(response))) {
        options.onMaintenance(response);
      }
      return response;
    },
  });
  return { kind, api };
}

export function createStaffClient(options: ClientPolicyOptions): PolicyClient {
  return createPolicyClient('staff', options);
}

export function createCustomerClient(options: ClientPolicyOptions): PolicyClient {
  return createPolicyClient('customer', options);
}

/**
 * For anonymous public screens (the order board, `/display/:slug`): never
 * sends cookies, so a TV a manager once signed in on still sees exactly what
 * any passer-by sees, and has no 401 policy (nothing to sign in to).
 */
export function createPublicClient(
  options: Omit<ClientPolicyOptions, 'credentials' | 'onUnauthorized'>,
): PolicyClient {
  return createPolicyClient('public', { ...options, credentials: 'omit' });
}

/** `${base}/${path}` with exactly one slash between them (`FND-FR-95`). */
export function apiUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}
