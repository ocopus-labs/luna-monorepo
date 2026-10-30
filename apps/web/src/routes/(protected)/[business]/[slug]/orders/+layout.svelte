<script lang="ts">
  import { PageEmpty, PageHeader } from '@ocopus/ui';
  import { getFeatureLabel } from '@ocopus/domain/browser';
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
  <div class="flex flex-col gap-8">
    <PageHeader title={label} />
    {#if access.reason === 'feature_disabled' || access.reason === 'feature_unavailable_for_type'}
      <PageEmpty
        kind="locked"
        icon="lock"
        title={m.orders_gate_off_title({ label })}
        description={m.orders_gate_off_body({ label })}
        action={{
          label: m.orders_gate_open_settings(),
          href: `/${business.type}/${business.slug}/settings`,
        }}
      />
    {:else if access.reason === 'plan'}
      <PageEmpty
        kind="locked"
        icon="lock"
        title={m.orders_gate_plan_title()}
        description={m.orders_gate_plan_body({ label })}
        action={{ label: m.orders_kds_see_plans(), href: '/dashboard/billing' }}
      />
    {:else}
      <PageEmpty
        kind="restricted"
        title={m.orders_gate_role_title({ label })}
        description={m.orders_gate_role_body({ business: business.name })}
      />
    {/if}
  </div>
{:else}
  {@render children()}
{/if}
