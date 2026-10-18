<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import OrderBoard from '$lib/kds/OrderBoard.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  // The hall board (PRD 04 §5.11; orders-kds-brief §10): the staff mode of
  // the shared order board (public-display-tracking-brief §4.1.1).
  let { data }: PageProps = $props();
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
</script>

<svelte:head
  ><title
    >{business
      ? m.kds_board_page_title_business({ business: business.name })
      : m.kds_board_page_title()}</title
  ></svelte:head
>

{#if business && data.kds?.view}
  <OrderBoard
    mode="staff"
    slug={business.slug}
    businessName={business.name}
    tenant={tenantBase(business.type, business.slug)}
    timezone={business.timezone}
  />
{/if}
