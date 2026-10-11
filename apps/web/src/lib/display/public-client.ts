import { createPublicClient, type PolicyClient } from '@ocopus/client-core';
import { publicEnv } from '$lib/env';

let client: PolicyClient | undefined;

/**
 * The browser's client for anonymous public screens (the order board,
 * public-display-tracking-brief §4.1.1): no cookies, no 401 redirect and no
 * maintenance navigation. The board shows its own paused state on a 503
 * and never leaves the page (D16).
 */
export function publicClient(): PolicyClient {
  client ??= createPublicClient({ baseUrl: publicEnv().PUBLIC_API_BASE });
  return client;
}
