<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import KitchenDisplay from '$lib/kds/KitchenDisplay.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  // The kitchen queue (PRD 04 §5.10; orders-kds-brief §9).
  let { data }: PageProps = $props();
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
</script>

<svelte:head
  ><title>{business ? m.kds_page_title({ business: business.name }) : m.nav_kds()}</title
  ></svelte:head
>

{#if business && data.kds?.view}
  {#key business.id}
    <KitchenDisplay
      businessId={business.id}
      businessName={business.name}
      businessLogo={business.logo}
      tenant={tenantBase(business.type, business.slug)}
      timezone={business.timezone}
      access={data.kds}
      nav={data.outcome === 'ok' && data.nav ? data.nav : { groups: [], bottom: [] }}
    />
  {/key}
{/if}
