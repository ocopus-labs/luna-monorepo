<script lang="ts">
  import { fetchPurchaseOrder, purchasingKeys, toSectionState } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, Icon, Skeleton } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import PoForm from '$lib/inventory/PoForm.svelte';
  import { poNoEditReason } from '$lib/inventory/purchasing';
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

<svelte:head
  ><title>{m.inv_edit_po_title()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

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
        ><Icon name="arrow-left" size={16} />{po.data?.orderNumber ??
          m.inv_purchase_order()}</Button
      >
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        {m.inv_edit_name({ name: po.data?.orderNumber ?? m.inv_draft_word() })}
      </h1>
    </header>
    {#if !access.managePurchasing}
      <StateNotice
        icon="forbidden"
        title={m.inv_edit_po_forbidden()}
        body={m.inv_edit_po_forbidden_body()}
      />
    {:else}
      <SectionView
        state={section}
        noun={m.inv_noun_the_purchase_order()}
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
          {@const noEdit = poNoEditReason(d)}
          {#if noEdit}
            <Alert tone="info" class="max-w-2xl">{noEdit}</Alert>
          {:else}
            <PoForm page={p} {access} {client} draft={d} />
          {/if}
        {/snippet}
      </SectionView>
    {/if}
  </div>
{/if}
