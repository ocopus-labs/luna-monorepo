<script lang="ts">
  import { PageHeader } from '@ocopus/ui';
  import { getFeatureLabel } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { navItemLabel } from '$lib/i18n/labels';
  import { businessVertical } from '$lib/i18n/vertical';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import type { LayoutProps } from './$types';

  // The KDS gate (ORD-FR-50): feature off or not on the plan renders its
  // state in the normal page column; otherwise the screen is the KDS's.
  let { data, children }: LayoutProps = $props();
  const access = $derived(data.kds);
  const business = $derived(data.outcome === 'ok' ? (data.context?.business ?? null) : null);
  const label = $derived(
    business
      ? navItemLabel(
          { id: 'kds', label: getFeatureLabel('kds', business.type) },
          businessVertical(),
        )
      : m.nav_kds(),
  );
</script>

<svelte:head>
  {#if access && !access.view && business}<title>{m.kds_gate_title({ feature: label, business: business.name })}</title>{/if}
</svelte:head>

{#if access && !access.view && business}
  <PageHeader class="pb-8 sm:pb-10" title={label} />
  {#if access.reason === 'plan'}
    <PlanLockedNotice
      feature="kds"
      businessType={business.type}
      tenant="/{business.type}/{business.slug}"
      owner={access.canEnableFeature}
      body={m.kds_gate_plan_body()}
    />
  {:else if access.reason === 'feature_disabled' || access.reason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="kitchen"
      title={m.kds_gate_off_title({ feature: label })}
      body={access.canEnableFeature
        ? m.kds_gate_off_owner({ feature: label })
        : m.kds_gate_off_staff({ feature: label })}
      href={access.canEnableFeature ? `/${business.type}/${business.slug}/settings` : null}
      action={m.kds_gate_open_settings()}
    />
  {:else}
    <StateNotice
      icon="forbidden"
      title={m.kds_gate_forbidden_title({ feature: label })}
      body={m.kds_gate_forbidden_body({ business: business.name })}
    />
  {/if}
{:else}
  {@render children()}
{/if}
