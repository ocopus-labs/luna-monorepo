<script lang="ts">
  import { getFeatureLabel } from '@ocopus/domain/browser';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import type { LayoutProps } from './$types';

  // The KDS gate (ORD-FR-50): feature off or not on the plan renders its
  // state in the normal page column; otherwise the screen is the KDS's.
  let { data, children }: LayoutProps = $props();
  const access = $derived(data.kds);
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
  const label = $derived(business ? getFeatureLabel('kds', business.type) : 'Kitchen display');
</script>

<svelte:head>
  {#if access && !access.view && business}<title>{label} · {business.name}</title>{/if}
</svelte:head>

{#if access && !access.view && business}
  <PageHeader title={label} />
  {#if access.reason === 'plan'}
    <PlanLockedNotice
      feature="kds"
      businessType={business.type}
      tenant="/{business.type}/{business.slug}"
      owner={access.canEnableFeature}
      body="Send orders to the kitchen on screen, with timers, stations and sounds. Kitchen tickets (KOT) stay on every plan."
    />
  {:else if access.reason === 'feature_disabled' || access.reason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="kitchen"
      title="{label} is turned off"
      body={access.canEnableFeature ? `Turn on ${label} in Settings to send tickets to a kitchen screen.` : `An owner can turn on ${label} in Settings.`}
      href={access.canEnableFeature ? `/${business.type}/${business.slug}/settings` : null}
      action="Open Settings"
    />
  {:else}
    <StateNotice icon="forbidden" title="You can't open {label}" body="Your role in {business.name} doesn't include it." />
  {/if}
{:else}
  {@render children()}
{/if}
