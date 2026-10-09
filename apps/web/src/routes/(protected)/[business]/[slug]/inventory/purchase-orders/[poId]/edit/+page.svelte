<script lang="ts">
  import {
    fetchPurchaseOrder,
    purchasingKeys,
    toSectionState,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, Icon, Skeleton } from '@ocopus/ui';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import PoForm from '$lib/inventory/PoForm.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /** Edit a draft PO (supplier, dates, lines); a sent PO is read-only. */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const poId = $derived(page.params.poId ?? '');

  const po = createQuery(() => ({
    queryKey: purchasingKeys.order(p?.businessId ?? '', poId),
    queryFn: () => fetchPurchaseOrder(client, p!.businessId, poId),
    enabled: !!p && !!access?.managePurchasing && !!poId,
  }));
  const section = $derived(toSectionState(po, { isEmpty: () => false }));
</script>

<svelte:head><title>Edit purchase order · Inventory{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8">
    <header class="flex flex-col gap-3">
      <Button
        variant="ghost"
        size="sm"
        href={`${p.tenant}/inventory/purchase-orders/${poId}`}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="arrow-left" size={16} />{po.data?.orderNumber ?? 'Purchase order'}</Button
      >
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        Edit {po.data?.orderNumber ?? 'draft'}
      </h1>
    </header>
    {#if !access.managePurchasing}
      <StateNotice
        icon="forbidden"
        title="Only a manager can edit a purchase order"
        body="Ask a manager or the owner to change it."
      />
    {:else}
      <SectionView
        state={section}
        noun="the purchase order"
        onRetry={() => po.refetch()}
        retrying={po.isFetching}
      >
        {#snippet loading()}
          <div class="flex flex-col gap-4">
            <Skeleton class="h-11 w-full max-w-xl" /><Skeleton class="h-11 w-80" /><Skeleton
              class="h-32 w-full"
            />
          </div>
        {/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data(d)}
          {#if d.status !== 'draft'}
            <Alert tone="info" class="max-w-2xl"
              >{d.orderNumber} has been sent, so it can’t be edited. Cancel it and raise a new one
              if the order changed.</Alert
            >
          {:else}
            <PoForm page={p} {access} {client} draft={d} />
          {/if}
        {/snippet}
      </SectionView>
    {/if}
  </div>
{/if}
