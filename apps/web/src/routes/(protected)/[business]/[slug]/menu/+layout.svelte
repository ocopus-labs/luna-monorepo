<script lang="ts">
  import { PageHeader } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { featureLabel } from '$lib/settings/feature-labels';
  import { noun } from '@ocopus/i18n/nouns';
  import { businessVertical } from '$lib/i18n/vertical';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import type { LayoutProps } from './$types';

  // The catalog gate (CAT-FR-01, -08): a caller who can't read the menu gets
  // one state in place (no redirect loop, no empty list).
  let { data, children }: LayoutProps = $props();
  const access = $derived(data.catalog);
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
  const vertical = $derived(businessVertical());
  // The feature's own name, as Settings lists it ("Turn on Catalog").
  const label = $derived(
    business ? featureLabel('menu', business.type) : noun('catalog', vertical),
  );
</script>

<svelte:head>
  {#if access && !access.read && business}<title>{label} · {business.name}</title>{/if}
</svelte:head>

{#if access && !access.read && business}
  <PageHeader class="pb-8 sm:pb-10" title={label} />
  {#if access.reason === 'feature_disabled' || access.reason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="lock"
      title={m.catalog_gate_off_title({ label })}
      body={access.canEnableFeature
        ? m.catalog_gate_off_can({ label, vertical })
        : m.catalog_gate_off_owner({ label })}
      href={access.canEnableFeature ? `/${business.type}/${business.slug}/settings` : null}
      action={m.catalog_open_settings()}
    />
  {:else if access.reason === 'plan'}
    <StateNotice
      icon="lock"
      title={m.catalog_gate_plan_title()}
      body={m.catalog_gate_plan_body({ label })}
      href="/dashboard/billing"
      action={m.catalog_see_plans()}
    />
  {:else}
    <StateNotice
      icon="forbidden"
      title={m.catalog_gate_role_title({ label })}
      body={m.catalog_gate_role_body({ business: business.name, vertical })}
    />
  {/if}
{:else}
  {@render children()}
{/if}
