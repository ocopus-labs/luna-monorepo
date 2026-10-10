<script lang="ts">
  import { Button, Icon } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { couponsPage } from '$lib/coupons/access';
  import CouponForm from '$lib/coupons/CouponForm.svelte';
  import CouponsNotice from '$lib/coupons/CouponsNotice.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /** New coupon (customers-brief §5.5): the builder with its summary rail. */
  let { data }: PageProps = $props();
  const p = $derived(couponsPage(data));
  const access = $derived(data.coupons);
  const client = browserStaffClient();
</script>

<svelte:head><title>New coupon · Coupons{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <header class="flex flex-col gap-3">
      <Button
        variant="ghost"
        size="sm"
        href={`${p.tenant}/coupons`}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="arrow-left" size={16} />Coupons</Button
      >
      <div class="flex flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          New coupon
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          Set the code and its rules; the summary says exactly what it will do.
        </p>
      </div>
    </header>
    {#if !access.read}
      <CouponsNotice page={p} {access} />
    {:else if !access.create}
      <StateNotice
        icon="lock"
        title="New coupons wait for the plan"
        body="Coupons are read-only during the plan grace period. Existing codes keep working."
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
