<script lang="ts">
  import OrderingPage from '$lib/store/OrderingPage.svelte';
  import StoreHome from '$lib/store/StoreHome.svelte';
  import { onlineStore } from '$lib/store/context.svelte';
  import type { PageData } from './$types';

  /**
   * `/<slug>/order` (plan §4.3): the ordering page, whatever `/<slug>`
   * opens. With ordering off it is the home (which says so), never an error.
   */
  let { data }: { data: PageData } = $props();
  const store = onlineStore();
</script>

{#if store}
  <OrderingPage dismissedAnnouncement={data.dismissedAnnouncement ?? null} canonical={false} />
{:else}
  <StoreHome featured={data.featured} dismissedAnnouncement={data.dismissedAnnouncement ?? null} canonical={false} />
{/if}
