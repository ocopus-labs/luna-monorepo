<script lang="ts">
  import OrderingPage from '$lib/store/OrderingPage.svelte';
  import StoreHome from '$lib/store/StoreHome.svelte';
  import { onlineStore } from '$lib/store/context.svelte';
  import { guestBusiness } from '$lib/store/business.svelte';
  import type { PageData } from './$types';

  /**
   * `/<slug>` (consumer-pages-plan v2 §4.3): the ordering page or the
   * business home, by the owner's landing choice (`auto` = ordering when it
   * is on). Never a dead end: with ordering off (or out of reach) it is the
   * home.
   */
  let { data }: { data: PageData } = $props();

  const business = guestBusiness();
  const store = onlineStore();
  const ordering = $derived(!!store && business.home.home.landing === 'order');
</script>

{#if ordering}
  <OrderingPage dismissedAnnouncement={data.dismissedAnnouncement ?? null} canonical />
{:else}
  <StoreHome featured={data.featured} dismissedAnnouncement={data.dismissedAnnouncement ?? null} canonical />
{/if}
