<script lang="ts">
  import { formatDate, type HqPurchasing } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Badge, Button } from '@ocopus/ui';
  import { allocationStateLabel, allocationStateTone } from '$lib/inventory/central-po';
  import { trimQty } from '$lib/inventory/transfers';
  import { outletHref } from './oversight';

  /**
   * RX-51 on HQ › Purchasing: the warehouses' central POs and how each one's
   * branch allocation stands (allocated, on transfers, sent, received, short
   * per branch). Quantities only; each opens the PO at the warehouse when
   * the caller manages it there.
   */
  interface Props {
    pos: HqPurchasing['centralPos'];
  }
  let { pos }: Props = $props();
</script>

<section aria-labelledby="hq-central-pos" class="flex flex-col gap-3" data-testid="hq-central-pos">
  <div class="flex flex-col gap-1">
    <h2 id="hq-central-pos" class="text-[0.9375rem] font-semibold text-foreground">
      {m.hq_cpo_title()}
    </h2>
    <p class="text-sm text-muted-foreground">{m.hq_cpo_lead()}</p>
  </div>
  {#if pos.length === 0}
    <p class="text-sm text-muted-foreground">{m.hq_cpo_none()}</p>
  {:else}
    <ul class="flex flex-col divide-y border-y">
      {#each pos as po (po.purchaseOrderId)}
        {@const href = outletHref(po.link, `/inventory/purchase-orders/${po.purchaseOrderId}`)}
        <li class="flex flex-col gap-2 py-3" data-po={po.purchaseOrderId}>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <span class="flex min-w-0 flex-col gap-0.5">
              <span class="flex flex-wrap items-center gap-2 font-medium text-foreground">
                <span>{po.orderNumber}</span>
                <Badge tone={allocationStateTone(po.state)}>{allocationStateLabel(po.state)}</Badge>
              </span>
              <span class="text-xs text-muted-foreground">
                {[po.warehouseName, po.supplierName, formatDate(po.orderDate)]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            {#if href}
              <Button
                size="sm"
                variant="ghost"
                {href}
                aria-label={m.hq_cpo_open_named({ number: po.orderNumber })}>{m.hq_cpo_open()}</Button
              >
            {/if}
          </div>
          <p class="text-xs text-muted-foreground tabular-nums">
            {m.hq_cpo_totals({
              ordered: trimQty(po.ordered),
              received: trimQty(po.received),
              allocated: trimQty(po.allocated),
              sent: trimQty(po.dispatched),
            })}
          </p>
          <ul class="flex flex-col gap-1 text-sm">
            {#each po.branches as b (b.businessId)}
              <li class="flex flex-wrap items-center justify-between gap-2">
                <span class="truncate text-foreground">{b.name}</span>
                <span class="text-xs text-muted-foreground tabular-nums">
                  {Number(b.short) > 0
                    ? m.hq_cpo_branch_short({
                        allocated: trimQty(b.allocated),
                        transfer: trimQty(b.onTransfer),
                        sent: trimQty(b.dispatched),
                        received: trimQty(b.received),
                        short: trimQty(b.short),
                      })
                    : m.hq_cpo_branch({
                        allocated: trimQty(b.allocated),
                        transfer: trimQty(b.onTransfer),
                        sent: trimQty(b.dispatched),
                        received: trimQty(b.received),
                      })}
                </span>
              </li>
            {/each}
          </ul>
        </li>
      {/each}
    </ul>
  {/if}
</section>
