<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { onMount } from 'svelte';
  import { browser } from '$app/environment';
  import { afterNavigate, goto, replaceState } from '$app/navigation';
  import { STORAGE_KEYS, browserStorage, readStored } from '@ocopus/client-core';
  import { IS_SPA } from '$lib/platform';
  import { page } from '$app/state';
  import { toast } from '@ocopus/ui';
  import IosInstallSheet from './IosInstallSheet.svelte';
  import PwaHead from './PwaHead.svelte';
  import UpdatePrompt from './UpdatePrompt.svelte';
  import { countStaffSession } from './install.svelte';
  import { themeColorFor } from './manifest';
  import { pwa } from './pwa.svelte';
  import { startPushBridge } from './push-bridge';
  import type { WebPushState } from './push-device';

  interface Props {
    /** The signed-in staff user (the push subscription belongs to them). */
    userId: string;
  }
  let { userId }: Props = $props();

  /**
   * The staff shell's PWA layer (pwa-brief §4.5, PWA-03/-05/-09/-10): the
   * manifest links, worker registration (production builds only), the
   * update toast, the iOS install sheet, the title-bar colour, the
   * `/launch` notice, and Web Push's page side (PUSH-06/07: the worker's
   * message bridge and the start-up re-registration). Mounted once, by
   * `(protected)/+layout.svelte`; never on guest or public pages.
   */
  if (browser) countStaffSession();

  /**
   * Re-register this browser's alerts when they're on here (a rotated key
   * or endpoint, the daily re-PUT; pwa-brief §6.7). Nothing is loaded,
   * asked or requested when alerts were never turned on in this browser.
   */
  function resyncPush() {
    const state = readStored<WebPushState>(browserStorage(), STORAGE_KEYS.webPushState);
    // Another account's leftover registration is stopped by `start()` too.
    if (!state) return;
    void import('./web-push').then(({ webPush }) => webPush().start(userId));
  }

  onMount(() => {
    pwa.start();
    if (!IS_SPA) {
      startPushBridge({ navigate: (path) => goto(path), resubscribe: resyncPush });
      resyncPush();
    }

    // The title bar follows the open page: the business's palette and the
    // device's light/dark choice, not a coloured brand bar (§4.2).
    const metas = Array.from(
      document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
    );
    const defaults = metas.map((m) => m.content);
    const root = document.documentElement;
    const sync = () => {
      const color = themeColorFor(root.dataset.palette, root.classList.contains('dark'));
      for (const meta of metas) meta.content = color;
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-palette'] });
    return () => {
      observer.disconnect();
      metas.forEach((m, i) => (m.content = defaults[i] ?? m.content));
    };
  });

  // `/launch/<surface>` for a role that can't open it lands on the role home
  // with `?notice=surface-unavailable` (§4.2).
  afterNavigate(() => {
    if (page.url.searchParams.get('notice') !== 'surface-unavailable') return;
    toast.info(m.pwa_surface_unavailable(), {
      description: m.pwa_surface_unavailable_body(),
    });
    const url = new URL(page.url);
    url.searchParams.delete('notice');
    replaceState(url, page.state);
  });
</script>

<PwaHead />
<UpdatePrompt />
<IosInstallSheet />
