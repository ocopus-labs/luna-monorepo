<script lang="ts">
  import { onMount } from 'svelte';
  import { browser } from '$app/environment';
  import { afterNavigate, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import { toast } from '@ocopus/ui';
  import IosInstallSheet from './IosInstallSheet.svelte';
  import PwaHead from './PwaHead.svelte';
  import UpdatePrompt from './UpdatePrompt.svelte';
  import { countStaffSession } from './install.svelte';
  import { themeColorFor } from './manifest';
  import { pwa } from './pwa.svelte';

  /**
   * The staff shell's PWA layer (pwa-brief §4.5, PWA-03/-05/-09/-10): the
   * manifest links, worker registration (production builds only), the
   * update toast, the iOS install sheet, the title-bar colour and the
   * `/launch` notice. Mounted once, by `(protected)/+layout.svelte`; never
   * on guest or public pages.
   */
  if (browser) countStaffSession();

  onMount(() => {
    pwa.start();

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
    toast.info("That screen isn't available to you here", {
      description: 'We opened your usual starting page instead.',
    });
    const url = new URL(page.url);
    url.searchParams.delete('notice');
    replaceState(url, page.state);
  });
</script>

<PwaHead />
<UpdatePrompt />
<IosInstallSheet />
