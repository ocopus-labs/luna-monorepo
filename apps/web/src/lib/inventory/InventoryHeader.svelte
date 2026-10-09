<script lang="ts">
  import type { Snippet } from 'svelte';
  import { PageTabs, type PageTab } from '@ocopus/ui';
  import type { InventoryAccess, InventoryPage } from './access';

  /**
   * The Inventory workspace frame (inventory-brief §4): title and one lead
   * line, the primary action on the right, route tabs under it (Stock ·
   * Counts · Wastage · Variance · Purchase orders · Suppliers · Prep, as the
   * role allows). Tabs scroll sideways on a phone.
   */
  type Section =
    | 'stock'
    | 'counts'
    | 'wastage'
    | 'variance'
    | 'purchase-orders'
    | 'suppliers'
    | 'prep';
  interface Props {
    page: InventoryPage;
    access: InventoryAccess;
    current: Section;
    title?: string;
    lead: string;
    actions?: Snippet;
  }
  let { page, access, current, title = 'Inventory', lead, actions }: Props = $props();

  const tabs = $derived<PageTab[]>(
    [
      { id: 'stock' as const, href: `${page.tenant}/inventory`, label: 'Stock', show: true },
      {
        id: 'counts' as const,
        href: `${page.tenant}/inventory/counts`,
        label: 'Counts',
        show: access.counts,
      },
      {
        id: 'wastage' as const,
        href: `${page.tenant}/inventory/wastage`,
        label: 'Wastage',
        show: access.wastage,
      },
      {
        id: 'variance' as const,
        href: `${page.tenant}/inventory/variance`,
        label: 'Variance',
        show: access.variance,
      },
      {
        id: 'purchase-orders' as const,
        href: `${page.tenant}/inventory/purchase-orders`,
        label: 'Purchase orders',
        show: access.purchaseOrders,
      },
      {
        id: 'suppliers' as const,
        href: `${page.tenant}/inventory/suppliers`,
        label: 'Suppliers',
        show: access.suppliers,
      },
      {
        id: 'prep' as const,
        href: `${page.tenant}/inventory/prep`,
        label: 'Prep',
        show: access.prep,
      },
    ]
      .filter((t) => t.show)
      .map((t) => ({ href: t.href, label: t.label, current: t.id === current })),
  );
</script>

<div class="flex flex-col gap-4">
  <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
    <div class="flex min-w-0 flex-col gap-1">
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        {title}
      </h1>
      <p class="text-[0.875rem] leading-6 text-muted-foreground">{lead}</p>
    </div>
    {#if actions}<div class="flex items-center gap-2">{@render actions()}</div>{/if}
  </header>
  {#if tabs.length > 1}
    <div class="border-b"><PageTabs label="Inventory" {tabs} /></div>
  {/if}
</div>
