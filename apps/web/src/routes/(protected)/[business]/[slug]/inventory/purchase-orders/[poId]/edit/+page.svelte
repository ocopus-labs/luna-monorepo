<script lang="ts">
  import { fetchPurchaseOrder, purchasingKeys, toSectionState } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { FormSkeleton, PageEmpty, PageHeader } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import PoForm from '$lib/inventory/PoForm.svelte';
  import { poNoEditReason } from '$lib/inventory/purchasing';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Edit a draft PO (supplier, dates, lines; UI-4c editor). A PO past draft
   * can't be edited: the page says why in the words of #392
   * (`poNoEditReason`, per status) and offers the way back to the order,
   * instead of a dead-end banner.
   */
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
  const noEdit = $derived(po.data ? poNoEditReason(po.data) : null);
  const backHref = $derived(p ? `${p.tenant}/inventory/purchase-orders/${poId}` : '');
</script>

<svelte:head
  ><title>{m.inv_edit_po_title()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.inv_edit_name({ name: po.data?.orderNumber ?? m.inv_draft_word() })}
      back={{ href: backHref, label: po.data?.orderNumber ?? m.inv_purchase_order() }}
    />
    {#if !access.managePurchasing}
      <PageEmpty
        kind="restricted"
        title={m.inv_edit_po_forbidden()}
        description={m.inv_edit_po_forbidden_body()}
      />
    {:else if section.status === 'loading'}
      <FormSkeleton rows={5} />
    {:else if section.status === 'error'}
      <PageEmpty
        kind="restricted"
        title={m.inv_u4_po_load_error()}
        description={section.error.message}
        action={{ label: m.common_retry(), onclick: () => po.refetch() }}
      />
    {:else if po.data && noEdit}
      <PageEmpty
        kind="restricted"
        title={m.inv_u4_po_cant_edit({ number: po.data.orderNumber })}
        description={noEdit}
        action={{ label: m.inv_u4_po_open({ number: po.data.orderNumber }), href: backHref }}
      />
    {:else if po.data}
      <PoForm page={p} {access} {client} draft={po.data} />
    {/if}
  </div>
{/if}
