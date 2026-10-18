<script lang="ts">
  import '$lib/store/guest-fonts.css';
  import type { Snippet } from 'svelte';
  import { page } from '$app/state';
  import { guestFontHref } from '$lib/store/guest-fonts';

  /**
   * Every guest page (GC2): the heading font faces are declared here (they
   * download only when a business picked one), and the picked one is
   * preloaded so the business name swaps in before it is noticed.
   */
  let { children }: { children: Snippet } = $props();

  const fontHref = $derived(guestFontHref(page.data.guestTheme?.font));
</script>

<svelte:head>
  {#if fontHref}
    <link rel="preload" as="font" type="font/woff2" href={fontHref} crossorigin="anonymous" />
  {/if}
</svelte:head>

{@render children()}
