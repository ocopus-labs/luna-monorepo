<script lang="ts">
  import OrderBoard from '$lib/kds/OrderBoard.svelte';
  import type { PageProps } from './$types';

  /**
   * `/display/:slug`: the public order board (PRD 19 PUB-FR-15..21,
   * public-display-tracking-brief §4). The page is the whole screen: no
   * public chrome, no cookie banner, no toast, no modal (§4.1.7).
   */
  let { data }: PageProps = $props();
  const name = $derived(data.queue?.businessName ?? '');
</script>

<svelte:head>
  <title>{name ? `Order board · ${name}` : 'Order board'}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<OrderBoard
  mode="public"
  slug={data.slug}
  businessName={name}
  timezone={data.queue?.timezone ?? 'Asia/Kolkata'}
  initial={data.queue}
  initialBlock={data.block}
  themeParam={data.themeParam}
/>
