<script lang="ts">
  import { PageHeader } from '@ocopus/ui';
  import { getFeatureLabel } from '@ocopus/domain/browser';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import type { LayoutProps } from './$types';
  import { m } from '@ocopus/i18n/messages';
  import { navItemLabel } from '$lib/i18n/labels';
  import { businessVertical } from '$lib/i18n/vertical';

  // The Orders gate: a caller who can't read orders gets one state in place.
  let { data, children }: LayoutProps = $props();
  const access = $derived(data.orders);
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
  const label = $derived(
    navItemLabel(
      {
        id: 'orders',
        label: business ? getFeatureLabel('orders', business.type) : 'Orders',
      },
      businessVertical(),
    ),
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
      title={m.orders_gate_off_title({ label })}
      body={m.orders_gate_off_body({ label })}
      href="/{business.type}/{business.slug}/settings"
      action={m.orders_gate_open_settings()}
    />
  {:else if access.reason === 'plan'}
    <StateNotice
      icon="lock"
      title={m.orders_gate_plan_title()}
      body={m.orders_gate_plan_body({ label })}
      href="/dashboard/billing"
      action={m.orders_kds_see_plans()}
    />
  {:else}
    <StateNotice
      icon="forbidden"
      title={m.orders_gate_role_title({ label })}
      body={m.orders_gate_role_body({ business: business.name })}
    />
  {/if}
{:else}
  {@render children()}
{/if}
