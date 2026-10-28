<script lang="ts" module>
  /** A page of the Stock area (the `current` tab). */
  export type InventorySection =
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

  /** Pages of the purchasing group: they show the purchasing tabs. */
  export const PURCHASING_SECTIONS: readonly InventorySection[] = [
    'purchase-orders',
    'goods-received',
    'bills',
    'returns',
    'payables',
    'suppliers',
  ];
</script>

<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import { PageTabs, type PageTab } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { InventoryAccess, InventoryPage } from './access';

  /**
   * The Stock area's tabs (UI-4b), for a page's `PageHeader` `tabs` slot.
   * Thirteen tabs overflowed at 1280 px, so they come in two groups:
   *
   *   Stock      Stock · Counts · Transfers · Write-offs · Variance · Reorder · Prep · Purchasing
   *   Purchasing Stock · Purchase orders · Goods received · Bills · Returns · Payables · Suppliers
   *
   * A purchasing page shows the second group ("Stock" leads back); every
   * other page the first, whose last tab opens purchasing. Tabs follow the
   * role's access, as before.
   */
  interface Props {
    page: InventoryPage;
    access: InventoryAccess;
    current: InventorySection;
  }
  let { page, access, current }: Props = $props();

  const vertical = $derived(businessVertical());
  const purchasing = $derived(PURCHASING_SECTIONS.includes(current));

  interface Entry {
    id: InventorySection | 'purchasing';
    path: string;
    label: string;
    show: boolean;
  }

  const purchasingEntries = $derived<Entry[]>([
    {
      id: 'purchase-orders',
      path: 'purchase-orders',
      label: m.inv_tab_purchase_orders(),
      show: access.purchaseOrders,
    },
    {
      id: 'goods-received',
      path: 'goods-received',
      label: m.inv_tab_goods_received(),
      show: access.goodsReceipts,
    },
    { id: 'bills', path: 'bills', label: m.inv_tab_bills(), show: access.purchaseBills },
    {
      id: 'returns',
      path: 'purchase-returns',
      label: m.inv_tab_returns(),
      show: access.purchaseReturns,
    },
    { id: 'payables', path: 'payables', label: m.inv_tab_payables(), show: access.payables },
    { id: 'suppliers', path: 'suppliers', label: m.inv_tab_suppliers(), show: access.suppliers },
  ]);
  const firstPurchasing = $derived(purchasingEntries.find((e) => e.show) ?? null);

  const entries = $derived<Entry[]>(
    purchasing
      ? [{ id: 'stock', path: '', label: m.inv_tab_stock(), show: true }, ...purchasingEntries]
      : [
          { id: 'stock', path: '', label: m.inv_tab_stock(), show: true },
          { id: 'counts', path: 'counts', label: m.inv_tab_counts(), show: access.counts },
          {
            id: 'transfers',
            path: 'transfers',
            label: m.inv_tab_transfers(),
            show: access.transfers,
          },
          {
            id: 'wastage',
            path: 'wastage',
            label: m.inv_tab_wastage({ vertical }),
            show: access.wastage,
          },
          { id: 'variance', path: 'variance', label: m.inv_tab_variance(), show: access.variance },
          { id: 'reorder', path: 'reorder', label: m.inv_tab_reorder(), show: access.reorder },
          {
            id: 'prep',
            path: 'prep',
            label: m.inv_tab_prep(),
            // QA INV-1: a shop makes no prep (gravies, doughs).
            show: access.prep && vertical !== 'retail',
          },
          {
            id: 'purchasing',
            path: firstPurchasing?.path ?? '',
            label: m.inv_ui_tab_purchasing(),
            show: !!firstPurchasing,
          },
        ],
  );

  const tabs = $derived<PageTab[]>(
    entries
      .filter((e) => e.show)
      .map((e) => ({
        href: e.path ? `${page.tenant}/inventory/${e.path}` : `${page.tenant}/inventory`,
        label: e.label,
        current: e.id === current,
      })),
  );
</script>

{#if tabs.length > 1}
  <div class="border-b"><PageTabs label={m.inv_title()} {tabs} /></div>
{/if}
