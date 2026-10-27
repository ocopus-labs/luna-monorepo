<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import type { Snippet } from 'svelte';
  import { PageTabs, type PageTab } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { featureLabel } from '$lib/settings/feature-labels';
  import type { InventoryAccess, InventoryPage } from './access';

  /**
   * The Inventory workspace frame (inventory-brief §4): title and one lead
   * line, the primary action on the right, route tabs under it (Stock ·
   * Counts · Wastage · Variance · Purchase orders · Goods received ·
   * Transfers · Bills · Returns · Payables · Reorder · Suppliers · Prep, as the
   * role allows). Tabs scroll sideways on a phone.
   */
  type Section =
    | 'stock'
    | 'counts'
    | 'wastage'
    | 'variance'
    | 'purchase-orders'
    | 'goods-received'
    | 'transfers'
    | 'bills'
    | 'returns'
    | 'payables'
    | 'reorder'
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
  let { page, access, current, title, lead, actions }: Props = $props();
  // QA INV-8: the title is the nav's word for this area ("Stock" in retail);
  // other languages their own word for it, as onboarding shows.
  const areaTitle = $derived(
    page.businessType ? featureLabel('inventory', page.businessType) : m.inv_title(),
  );

  const tabs = $derived<PageTab[]>(
    [
      {
        id: 'stock' as const,
        href: `${page.tenant}/inventory`,
        label: m.inv_tab_stock(),
        show: true,
      },
      {
        id: 'counts' as const,
        href: `${page.tenant}/inventory/counts`,
        label: m.inv_tab_counts(),
        show: access.counts,
      },
      {
        id: 'wastage' as const,
        href: `${page.tenant}/inventory/wastage`,
        label: m.inv_tab_wastage({ vertical: businessVertical() }),
        show: access.wastage,
      },
      {
        id: 'variance' as const,
        href: `${page.tenant}/inventory/variance`,
        label: m.inv_tab_variance(),
        show: access.variance,
      },
      {
        id: 'purchase-orders' as const,
        href: `${page.tenant}/inventory/purchase-orders`,
        label: m.inv_tab_purchase_orders(),
        show: access.purchaseOrders,
      },
      {
        id: 'goods-received' as const,
        href: `${page.tenant}/inventory/goods-received`,
        label: m.inv_tab_goods_received(),
        show: access.goodsReceipts,
      },
      {
        id: 'transfers' as const,
        href: `${page.tenant}/inventory/transfers`,
        label: m.inv_tab_transfers(),
        show: access.transfers,
      },
      {
        id: 'bills' as const,
        href: `${page.tenant}/inventory/bills`,
        label: m.inv_tab_bills(),
        show: access.purchaseBills,
      },
      {
        id: 'returns' as const,
        href: `${page.tenant}/inventory/purchase-returns`,
        label: m.inv_tab_returns(),
        show: access.purchaseReturns,
      },
      {
        id: 'payables' as const,
        href: `${page.tenant}/inventory/payables`,
        label: m.inv_tab_payables(),
        show: access.payables,
      },
      {
        id: 'reorder' as const,
        href: `${page.tenant}/inventory/reorder`,
        label: m.inv_tab_reorder(),
        show: access.reorder,
      },
      {
        id: 'suppliers' as const,
        href: `${page.tenant}/inventory/suppliers`,
        label: m.inv_tab_suppliers(),
        show: access.suppliers,
      },
      {
        id: 'prep' as const,
        href: `${page.tenant}/inventory/prep`,
        label: m.inv_tab_prep(),
        // QA INV-1: a shop makes no prep (gravies, doughs); the page stays for one that has it.
        show: access.prep && businessVertical() !== 'retail',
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
        {title ?? areaTitle}
      </h1>
      <p class="text-[0.875rem] leading-6 text-muted-foreground">{lead}</p>
    </div>
    {#if actions}<div class="flex items-center gap-2">{@render actions()}</div>{/if}
  </header>
  {#if tabs.length > 1}
    <div class="border-b"><PageTabs label={m.inv_title()} {tabs} /></div>
  {/if}
</div>
