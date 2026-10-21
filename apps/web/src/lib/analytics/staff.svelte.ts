import { onMount } from 'svelte';
import { afterNavigate } from '$app/navigation';
import { page } from '$app/state';
import { publicEnv } from '$lib/env';
import { i18n } from '$lib/i18n/locale.svelte';
import { shell } from '$lib/local/telemetry';
import { offlineState } from '$lib/offline/status.svelte';
import { DISTRIBUTION } from '$lib/platform';
import { productAnalytics, track } from './gate';

/**
 * Staff product analytics wiring (PostHog plan PR 3), called once by the
 * protected layout: consent, the person, the blocks (an admin acting as
 * them, the platform console, offline) and page views go to the gate. The
 * gate loads `./runtime` (when and which transport) and then a transport
 * only when all of them allow it, after the first paint, an idle moment
 * and the first tap or key (or 10 s); in the app builds also after the till
 * or kitchen board painted and the screen's reads settled.
 *
 * With `PUBLIC_POSTHOG_KEY` empty nothing is configured: the gate drops
 * every call and nothing is ever imported.
 */

interface StaffData {
  readonly user: { readonly id: string };
  readonly impersonatedBy: string | null;
  /** The person's analytics consent; null = not read on this load. */
  readonly analyticsConsent?: boolean | null;
}

function isAdminRoute(routeId: string | null): boolean {
  return (
    !!routeId && (routeId === '/(protected)/admin' || routeId.startsWith('/(protected)/admin/'))
  );
}

function online(): boolean {
  return !offlineState.active && (typeof navigator === 'undefined' || navigator.onLine !== false);
}

export function useStaffAnalytics(
  data: () => StaffData,
  queryClient: { isFetching: () => number },
): void {
  $effect.pre(() => {
    const d = data();
    productAnalytics.setUser(d.user.id, d.analyticsConsent ?? null);
  });
  $effect.pre(() => {
    productAnalytics.setBlocked({
      impersonated: !!data().impersonatedBy,
      admin: isAdminRoute(page.route.id),
    });
  });

  // Offline: nothing is sent or kept. `offline_mode_entered` goes once the
  // device is back (an event sent offline would only be dropped).
  let wasOffline = false;
  $effect(() => {
    const on = online();
    productAnalytics.setOnline(on);
    if (!on) wasOffline = true;
    else if (wasOffline) {
      wasOffline = false;
      track('offline_mode_entered');
    }
  });

  afterNavigate(() => productAnalytics.pageview(page.route.id));

  onMount(() => {
    const env = publicEnv();
    const sync = () => productAnalytics.setOnline(online());
    addEventListener('online', sync);
    addEventListener('offline', sync);
    if (env.PUBLIC_POSTHOG_KEY) {
      const runtime = () => import('./runtime');
      productAnalytics.configure({
        ready: () => runtime().then((r) => r.ready(queryClient)),
        person: () => ({ platform: shell(), distribution: DISTRIBUTION, locale: i18n.locale }),
        load: () =>
          runtime().then((r) =>
            r.load({
              key: env.PUBLIC_POSTHOG_KEY,
              host: env.PUBLIC_POSTHOG_HOST,
              uiHost: env.PUBLIC_POSTHOG_UI_HOST,
              replaySample: env.PUBLIC_POSTHOG_REPLAY_SAMPLE,
              route: () => page.route.id,
              userId: () => data().user.id,
              pageData: () => page.data,
              online,
              allowed: () => productAnalytics.allowed,
            }),
          ),
      });
    }
    return () => {
      removeEventListener('online', sync);
      removeEventListener('offline', sync);
      // Off the staff screens (sign-out, a sign-in or public page): nothing is recorded.
      productAnalytics.leave();
    };
  });
}

/**
 * The tenant layout: group `business` by id with its type and plan tier,
 * and the person's role there as an event property. Never the name or slug.
 */
export function useBusinessAnalytics(
  business: () => { id: string; type: string; tier: string; role: string } | null,
): void {
  $effect.pre(() => {
    const b = business();
    productAnalytics.setBusiness(
      b
        ? {
            id: b.id,
            role: b.role,
            props: { business_type: b.type, plan_tier: b.tier.toLowerCase() },
          }
        : null,
    );
  });
  $effect(() => () => productAnalytics.setBusiness(null));
}
