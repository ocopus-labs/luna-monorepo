<script lang="ts">
  import { PageEmpty, PageHeader } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { couponsPage } from '$lib/coupons/access';
  import CouponForm from '$lib/coupons/CouponForm.svelte';
  import CouponsGate from '$lib/coupons/CouponsGate.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * New coupon (customers-brief §5.5): the builder with its summary rail.
   * UI-4e: under the shared `PageHeader` (back to Coupons); closed or
   * read-only states are `PageEmpty`.
   */
  let { data }: PageProps = $props();
  const p = $derived(couponsPage(data));
  const access = $derived(data.coupons);
  const client = browserStaffClient();
</script>

<svelte:head
  ><title
    >{p
      ? m.coupons_head_sub_business({ page: m.coupons_new(), business: p.businessName })
      : m.coupons_head_sub({ page: m.coupons_new() })}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <PageHeader
      title={m.coupons_new()}
      description={m.coupons_new_lead()}
      back={{ href: `${p.tenant}/coupons`, label: m.coupons_title() }}
    />
    {#if !access.read}
      <CouponsGate page={p} {access} />
    {:else if !access.create}
      <PageEmpty
        kind="locked"
        level={2}
        icon="coupons"
        title={m.coupons_new_wait_title()}
        description={m.coupons_new_wait_body()}
      />
    {:else}
      <CouponForm
        page={p}
        {access}
        {client}
        onSaved={(c) => goto(`${p.tenant}/coupons/${c.id}`, { replaceState: true })}
      />
    {/if}
  </div>
{/if}
