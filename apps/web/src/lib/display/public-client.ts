import {
  BOARD_DEVICE_HEADER,
  boardDeviceId,
  browserStorage,
  createPublicClient,
  maintenanceUrl,
  returnToFromUrl,
  type PolicyClient,
} from '@ocopus/client-core';
import { browser } from '$app/environment';
import { publicEnv } from '$lib/env';

let board: PolicyClient | undefined;
let plain: PolicyClient | undefined;
let tracker: PolicyClient | undefined;

/**
 * The order board's client (public-display-tracking-brief §4.1.1): no
 * cookies, no 401 redirect and **no maintenance navigation**. The board
 * shows its own paused state on a 503 and never leaves the page (D16). It
 * sends this screen's random device id so the API's board limit counts per
 * TV, not per shared address.
 */
export function boardClient(): PolicyClient {
  // Only a browser has a device: during SSR the component builds a client
  // too (unused there), and a server-wide singleton must not carry an id.
  if (!browser) return createPublicClient({ baseUrl: publicEnv().PUBLIC_API_BASE });
  board ??= createPublicClient({
    baseUrl: publicEnv().PUBLIC_API_BASE,
    headers: { [BOARD_DEVICE_HEADER]: boardDeviceId(browserStorage()) },
  });
  return board;
}

/**
 * Anonymous reads that handle maintenance in place (the `/maintenance`
 * page's own probe): no cookies, no 401 policy, no navigation.
 */
export function publicClient(): PolicyClient {
  plain ??= createPublicClient({ baseUrl: publicEnv().PUBLIC_API_BASE });
  return plain;
}

/**
 * Anonymous customer trackers (the waitlist tracker): a 503 MAINTENANCE
 * goes to `/maintenance` with this page as the way back (§6.2).
 */
export function publicTrackerClient(): PolicyClient {
  tracker ??= createPublicClient({
    baseUrl: publicEnv().PUBLIC_API_BASE,
    onMaintenance: goToMaintenance,
  });
  return tracker;
}

/** Leave for `/maintenance`, keeping path + query to come back to (§6.2). */
export function goToMaintenance(): void {
  const here = new URL(window.location.href);
  if (here.pathname === '/maintenance') return;
  window.location.assign(maintenanceUrl(returnToFromUrl(here)));
}
