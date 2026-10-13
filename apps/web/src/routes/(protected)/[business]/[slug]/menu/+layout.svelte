<script lang="ts">
  import { getFeatureLabel } from '@ocopus/domain/browser';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import type { LayoutProps } from './$types';

  // The catalog gate (CAT-FR-01, -08): a caller who can't read the menu gets
  // one state in place (no redirect loop, no empty list).
  let { data, children }: LayoutProps = $props();
  const access = $derived(data.catalog);
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
  const label = $derived(business ? getFeatureLabel('menu', business.type) : 'Menu');
</script>

<svelte:head>
  {#if access && !access.read && business}<title>{label} · {business.name}</title>{/if}
</svelte:head>

{#if access && !access.read && business}
  <PageHeader title={label} />
  {#if access.reason === 'feature_disabled' || access.reason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="lock"
      title="{label} is turned off"
      body={access.canEnableFeature
        ? `Turn on ${label} in Settings to build your menu and sell from it.`
        : `An owner can turn on ${label} in Settings.`}
      href={access.canEnableFeature ? `/${business.type}/${business.slug}/settings` : null}
      action="Open Settings"
    />
  {:else if access.reason === 'plan'}
    <StateNotice
      icon="lock"
      title="Not on your plan"
      body="Your plan doesn't include {label}."
      href="/dashboard/billing"
      action="See plans"
    />
  {:else}
    <StateNotice
      icon="forbidden"
      title="You can't open {label}"
      body="Your role in {business.name} doesn't include the menu. Ask an owner if you need it."
    />
  {/if}
{:else}
  {@render children()}
{/if}
