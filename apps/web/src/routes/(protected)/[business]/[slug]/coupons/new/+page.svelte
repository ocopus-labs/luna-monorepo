<script lang="ts">
  import { Button, Icon } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { couponsPage } from '$lib/coupons/access';
  import CouponForm from '$lib/coupons/CouponForm.svelte';
  import CouponsNotice from '$lib/coupons/CouponsNotice.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /** New coupon (customers-brief §5.5): the builder with its summary rail. */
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
    <header class="flex flex-col gap-3">
      <Button
        variant="ghost"
        size="sm"
        href={`${p.tenant}/coupons`}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="arrow-left" size={16} />{m.coupons_title()}</Button
      >
      <div class="flex flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {m.coupons_new()}
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          {m.coupons_new_lead()}
        </p>
      </div>
    </header>
    {#if !access.read}
      <CouponsNotice page={p} {access} />
    {:else if !access.create}
      <StateNotice
        icon="lock"
        title={m.coupons_new_wait_title()}
        body={m.coupons_new_wait_body()}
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
