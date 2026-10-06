import type { QueryClient } from '@tanstack/svelte-query';
import { clearAllQueries, createStaffAuth, type StaffAuth } from '@ocopus/client-core';
import { toast } from '@ocopus/ui';
import { publicEnv } from '$lib/env';

/** The browser's Better Auth client (`/api/auth`, via the dev proxy when PUBLIC_API_BASE is empty). */
export function browserStaffAuth(): StaffAuth {
  return createStaffAuth({ baseUrl: publicEnv().PUBLIC_API_BASE });
}

/**
 * Sign out of the staff identity (first slice of `signOutEverywhere`,
 * `FND-FR-76`): end the session, drop every query and toast, then
 * hard-navigate so no in-memory state of this user survives. The offline
 * queue, sockets, IndexedDB and service-worker steps join here as those
 * layers land.
 */
export async function signOutEverywhere(queryClient: QueryClient): Promise<void> {
  try {
    await browserStaffAuth().signOut();
  } finally {
    await clearAllQueries(queryClient);
    toast.clear();
    window.location.assign('/login');
  }
}
