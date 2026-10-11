import { goto } from '$app/navigation';

/**
 * Server-only routes the client router doesn't know: `/launch` (the
 * installed app's start URL, pwa-brief §4.2) is a `+server.ts` redirect, and
 * on the client `/launch/orders` would otherwise match the tenant route
 * `/[business]/[slug]`. These need a full navigation.
 */
const SERVER_ONLY = /^\/launch(?:[/?#]|$)/;

export function isServerOnlyPath(path: string): boolean {
  return SERVER_ONLY.test(path);
}

/** Leave the sign-in screens for `target` (already `safeReturnTo`-checked). */
export async function goAfterSignIn(target: string): Promise<void> {
  if (isServerOnlyPath(target)) {
    window.location.replace(target);
    return;
  }
  await goto(target, { invalidateAll: true, replaceState: true });
}
