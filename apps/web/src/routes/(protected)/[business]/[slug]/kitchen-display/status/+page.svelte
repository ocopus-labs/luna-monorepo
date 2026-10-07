<script lang="ts">
  import HallBoard from '$lib/kds/HallBoard.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  // The hall board (PRD 04 §5.11; orders-kds-brief §10).
  let { data }: PageProps = $props();
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
</script>

<svelte:head><title>Order board{business ? ` · ${business.name}` : ''}</title></svelte:head>

{#if business && data.kds?.view}
  <HallBoard
    slug={business.slug}
    businessName={business.name}
    tenant={tenantBase(business.type, business.slug)}
    timezone={business.timezone}
  />
{/if}
