import { createPublicClient, type PolicyClient } from '@ocopus/client-core';
import type { RequestEvent } from '@sveltejs/kit';
import { serverConfig } from './env';

/**
 * The public order board's server client: anonymous (`credentials: 'omit'`,
 * so SvelteKit's fetch forwards no cookie even to a same-host API), with the
 * screen's address for the API's per-IP throttle.
 */
export function serverPublicClient(
  event: Pick<RequestEvent, 'fetch' | 'getClientAddress'>,
): PolicyClient {
  const { apiOrigin } = serverConfig();
  let clientAddress: string | undefined;
  try {
    clientAddress = event.getClientAddress();
  } catch {
    clientAddress = undefined;
  }
  return createPublicClient({
    baseUrl: apiOrigin,
    fetch: (req) => event.fetch(req),
    ...(clientAddress && { headers: { 'x-forwarded-for': clientAddress } }),
  });
}
