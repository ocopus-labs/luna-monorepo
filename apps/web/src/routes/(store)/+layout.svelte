<script lang="ts">
  import '$lib/store/guest-fonts.css';
  import type { Snippet } from 'svelte';
  import { browser } from '$app/environment';
  import { afterNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import { onDestroy } from 'svelte';
  import { isLunaLocale, type LunaLocale } from '@ocopus/i18n';
  import { publicEnv } from '$lib/env';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { guestAnalytics } from '$lib/store/guest-analytics.svelte';
  import { guestFontHref } from '$lib/store/guest-fonts';
  import { hostConfig } from '$lib/host-config';
  import { resolveHost } from '$lib/hosts';
  import { APPLE_TOUCH_ICON } from '$lib/pwa/manifest';

  /**
   * Every guest page (GC2): the heading font faces are declared here (they
   * download only when a business picked one), and the picked one is
   * preloaded so the business name swaps in before it is noticed.
   */
  let { children }: { children: Snippet } = $props();

  const fontHref = $derived(guestFontHref(page.data.guestTheme?.font));

  /*
   * The guest app (CX3, plan §12.4): on the guest host every guest page
   * links that host's manifest (`/manifest.webmanifest` answers per host),
   * so Android Chrome offers to install the customer hub. Never on a single
   * origin or the app host, where the manifest is the staff app's.
   */
  const installable = $derived(resolveHost(page.url, hostConfig()).kind === 'guest');
  const appName = publicEnv().PUBLIC_APP_NAME;

  /*
   * The guest's language (i18n PR 4): the one this page's server load chose
   * (`?lang`, the guest cookie, the browser, limited to the business's), so
   * the browser renders in it with no flash. Set during init, before the root
   * layout settles the staff chain on mount; a guest's own pick from the
   * header (`chooseGuest`) then holds across client navigations. Leaving the
   * guest pages hands back to the device / person chain.
   */
  const serverLocale = (): LunaLocale | null => {
    const l = page.data.guestLocale as unknown;
    return isLunaLocale(l) ? l : null;
  };
  let applied = serverLocale();
  if (applied) i18n.enterGuest(applied);
  $effect(() => {
    const l = serverLocale();
    // Only a new server decision (another business, a `?lang` link) moves
    // it; the guest's own pick stays until then.
    if (l && l !== applied) {
      applied = l;
      i18n.enterGuest(l);
    }
  });
  onDestroy(() => i18n.leaveGuest());

  /*
   * Usage statistics (PostHog plan PR 5): configured during init, so a
   * page's first event (its child mounts first) isn't dropped. Nothing is
   * imported until the page is idle; then the cookieless beacon, or the
   * full SDK on a menu once the guest chose Allow
   * (`$lib/store/guest-analytics.svelte`). No key, nothing at all.
   */
  if (browser && publicEnv().PUBLIC_POSTHOG_KEY) {
    guestAnalytics.configure({
      route: page.route.id,
      start: () => import('$lib/store/guest-analytics-runtime').then((r) => r.start()),
    });
  }
  afterNavigate(() => guestAnalytics.pageview(page.route.id));

  // `hreflang` alternates (plan §8 PR 4): the same page in each offered
  // language (`?lang=`), plus `x-default`. The pages stay `noindex`; this
  // tells crawlers and share previews the languages exist.
  const alternates = $derived.by(() => {
    const offered = (page.data.guestLanguages as readonly LunaLocale[] | undefined) ?? [];
    // Never on a tracker: its URL is a bearer token (orders, bookings).
    if (offered.length < 2 || page.route.id?.includes('/track/') || page.route.id?.includes('/booking/')) return [];
    const href = (lang: string | null) => {
      const url = new URL(page.url);
      if (lang) url.searchParams.set('lang', lang);
      else url.searchParams.delete('lang');
      return url.href;
    };
    return [
      ...offered.map((lang) => ({ hreflang: lang, href: href(lang) })),
      { hreflang: 'x-default', href: href(null) },
    ];
  });
</script>

<svelte:head>
  {#if installable}
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="apple-touch-icon" href={APPLE_TOUCH_ICON} />
    <meta name="apple-mobile-web-app-title" content={appName} />
  {/if}
  {#each alternates as alt (alt.hreflang)}
    <link rel="alternate" hreflang={alt.hreflang} href={alt.href} />
  {/each}
  {#if fontHref}
    <link rel="preload" as="font" type="font/woff2" href={fontHref} crossorigin="anonymous" />
  {/if}
</svelte:head>

{@render children()}
