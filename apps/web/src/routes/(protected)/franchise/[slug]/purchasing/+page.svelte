<script lang="ts">
  import {
    fetchHqPurchasing,
    formatDate,
    hqKeys,
    isBrandOwner,
    toSectionState,
    type HqPurchasing,
    type HqPurchasingCurrency,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Badge, Button, EmptyState, StatStrip, Table, type Stat } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqOutletList, {
    type HqOutletField,
    type HqOutletListRow,
  } from '$lib/hq/HqOutletList.svelte';
  import HqTableSkeleton from '$lib/hq/HqTableSkeleton.svelte';
  import HqCentralPos from '$lib/hq/HqCentralPos.svelte';
  import NotCoveredList from '$lib/hq/NotCoveredList.svelte';
  import { count, money } from '$lib/hq/format';
  import { outletHref } from '$lib/hq/oversight';
  import { AGEING_BUCKETS, ageingBucketLabel } from '$lib/inventory/payables';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Purchasing (RX-43 `hq/purchasing`): per outlet in the caller's
   * scope, its open purchase orders, goods received but not billed, and what
   * it owes its suppliers with the ageing, exactly as its own Payables
   * screen totals them (voided payments excluded). Money per currency, only
   * for roles that see it; franchisees sharing only the console are named,
   * never read. Each row opens the outlet's Payables or Purchase orders
   * where the caller manages it.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const client = browserStaffClient();
  const env = publicEnv();

  const query = createQuery(() => ({
    queryKey: hqKeys.purchasing(brand?.id ?? ''),
    queryFn: () => fetchHqPurchasing(client, brand!.id),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(query, {
      isEmpty: (d) =>
        d.outlets.length === 0 && d.notCovered.length === 0 && d.consoleOnly.length === 0,
    }),
  );
  const skeletonLabels = $derived([
    m.hq_pu_stat_owed(),
    m.hq_pu_stat_overdue(),
    m.hq_pu_stat_on_order(),
    m.hq_pu_stat_open_pos(),
  ]);

  /** The outlet table as phone rows (QA HQ-2): the same figures, stacked. */
  function phoneRows(d: HqPurchasing): HqOutletListRow[] {
    return d.outlets.map((o) => {
      const payables = outletHref(o.link, '/inventory/payables');
      const orders = outletHref(o.link, '/inventory/purchase-orders');
      const fields: HqOutletField[] = [
        {
          id: 'open-pos',
          label: m.hq_pu_col_open_pos(),
          value: count(o.openPos),
          detail: [
            ...(d.money ? [money(o.openPoValue, o.currency)] : []),
            m.hq_pu_po_detail({
              approval: String(o.awaitingApproval),
              late: String(o.overduePos),
              drafts: String(o.draftPos),
            }),
          ],
        },
        {
          id: 'to-bill',
          label: m.hq_pu_col_to_bill(),
          value: d.money ? money(o.receiptsToBillValue, o.currency) : count(o.receiptsToBill),
          detail: o.oldestReceiptToBill
            ? m.hq_pu_bill_detail({
                count: String(o.receiptsToBill),
                date: formatDate(o.oldestReceiptToBill),
              })
            : d.money
              ? count(o.receiptsToBill)
              : null,
        },
        {
          id: 'owed',
          label: m.hq_pu_col_owed(),
          value: d.money
            ? money(o.balance, o.currency)
            : m.hq_pu_owed_detail({ count: String(o.suppliersOwed) }),
          detail: d.money ? m.hq_pu_owed_detail({ count: String(o.suppliersOwed) }) : null,
        },
        {
          id: 'overdue',
          label: m.hq_pu_col_overdue(),
          value: d.money ? money(o.overdue, o.currency) : count(o.suppliersOverdue),
          tone: d.money && Number(o.overdue) > 0 ? 'warning' : null,
        },
      ];
      if (d.money) {
        fields.push({
          id: 'advances',
          label: m.hq_pu_col_advances(),
          value: money(o.advances, o.currency),
        });
      }
      return {
        id: o.businessId,
        name: o.name,
        note: o.kind === 'warehouse' ? m.hq_kind_warehouse() : null,
        fields,
        actions: [
          ...(orders
            ? [
                {
                  label: m.hq_pu_pos(),
                  href: orders,
                  ariaLabel: m.hq_pu_pos_named({ name: o.name }),
                },
              ]
            : []),
          ...(payables
            ? [
                {
                  label: m.hq_pu_payables(),
                  href: payables,
                  ariaLabel: m.hq_pu_payables_named({ name: o.name }),
                },
              ]
            : []),
        ],
      };
    });
  }

  function stats(d: HqPurchasing): Stat[] {
    const multi = d.currencies.length > 1;
    const sum = (k: 'openPos' | 'awaitingApproval' | 'receiptsToBill' | 'suppliersOverdue') =>
      count(d.outlets.reduce((s, o) => s + o[k], 0));
    const label = (one: string, many: string) => (multi ? many : one);
    return [
      ...d.currencies.flatMap((c: HqPurchasingCurrency): Stat[] => [
        {
          id: `owed-${c.currency}`,
          label: label(m.hq_pu_stat_owed(), m.hq_pu_stat_owed_in({ currency: c.currency })),
          value: money(c.balance, c.currency),
        },
        {
          id: `overdue-${c.currency}`,
          label: label(m.hq_pu_stat_overdue(), m.hq_pu_stat_overdue_in({ currency: c.currency })),
          value: money(c.overdue, c.currency),
        },
        {
          id: `order-${c.currency}`,
          label: label(m.hq_pu_stat_on_order(), m.hq_pu_stat_on_order_in({ currency: c.currency })),
          value: money(c.openPoValue, c.currency),
        },
        {
          id: `bill-${c.currency}`,
          label: label(m.hq_pu_stat_to_bill(), m.hq_pu_stat_to_bill_in({ currency: c.currency })),
          value: money(c.receiptsToBillValue, c.currency),
        },
        {
          id: `adv-${c.currency}`,
          label: label(m.hq_pu_stat_advances(), m.hq_pu_stat_advances_in({ currency: c.currency })),
          value: money(c.advances, c.currency),
        },
      ]),
      { id: 'pos', label: m.hq_pu_stat_open_pos(), value: sum('openPos') },
      { id: 'approve', label: m.hq_pu_stat_to_approve(), value: sum('awaitingApproval') },
      { id: 'receipts', label: m.hq_pu_stat_receipts(), value: sum('receiptsToBill') },
      {
        id: 'suppliers',
        label: m.hq_pu_stat_suppliers_overdue(),
        value: sum('suppliersOverdue'),
      },
    ];
  }
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_purchasing(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_purchasing()}</title
  ></svelte:head
>

{#if brand}
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_pu_title()} lead={m.hq_pu_lead()} />
  {#if coverage}<CoverageHeader {coverage} owner={isBrandOwner(brand.role)} />{/if}

  <SectionView
    state={section}
    noun={m.hq_pu_noun()}
    onRetry={() => query.refetch()}
    retrying={query.isFetching}
  >
    {#snippet loading()}<HqTableSkeleton labels={skeletonLabels} columns={5} />{/snippet}
    {#snippet empty()}
      <EmptyState align="start" icon="receipts" title={m.hq_no_outlets_title()} />
    {/snippet}
    {#snippet data(d)}
      <div class="flex flex-col gap-10" data-testid="hq-purchasing">
        <StatStrip stats={stats(d)} />

        {#each d.currencies as c (c.currency)}
          <section aria-labelledby={`hq-pu-age-${c.currency}`} class="flex flex-col gap-3">
            <h2
              id={`hq-pu-age-${c.currency}`}
              class="text-[0.9375rem] font-semibold text-foreground"
            >
              {d.currencies.length > 1
                ? m.hq_pu_ageing_title_in({ currency: c.currency })
                : m.hq_pu_ageing_title()}
            </h2>
            <ul class="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-5">
              {#each AGEING_BUCKETS as b (b)}
                <li class="flex flex-col gap-0.5 border-t pt-2" data-bucket={b}>
                  <span class="text-xs text-muted-foreground">{ageingBucketLabel(b)}</span>
                  <span class="text-base font-semibold text-foreground tabular-nums"
                    >{money(c.ageing[b], c.currency)}</span
                  >
                </li>
              {/each}
            </ul>
          </section>
        {/each}

        {#if d.outlets.length > 0}
          <HqOutletList
            rows={phoneRows(d)}
            label={m.hq_pu_outlets_table()}
            testid="hq-purchasing-list"
          />
          <Table.Root class="max-sm:hidden" label={m.hq_pu_outlets_table()}>
            <Table.Header>
              <Table.Row>
                <Table.Head
                  class="sticky left-0 z-10 bg-background shadow-[inset_-1px_0_0_var(--border)]"
                  >{m.hq_col_outlet()}</Table.Head
                >
                <Table.Head numeric>{m.hq_pu_col_open_pos()}</Table.Head>
                <Table.Head numeric>{m.hq_pu_col_to_bill()}</Table.Head>
                <Table.Head numeric>{m.hq_pu_col_owed()}</Table.Head>
                <Table.Head numeric>{m.hq_pu_col_overdue()}</Table.Head>
                {#if d.money}<Table.Head numeric>{m.hq_pu_col_advances()}</Table.Head>{/if}
                <Table.Head><span class="sr-only">{m.hq_pu_payables()}</span></Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each d.outlets as o (o.businessId)}
                {@const payables = outletHref(o.link, '/inventory/payables')}
                {@const orders = outletHref(o.link, '/inventory/purchase-orders')}
                <Table.Row data-outlet={o.businessId}>
                  <Table.Head
                    scope="row"
                    class="sticky left-0 z-10 h-14 bg-background text-sm font-normal whitespace-normal text-foreground shadow-[inset_-1px_0_0_var(--border)]"
                  >
                    <span class="flex max-w-40 min-w-0 flex-col sm:max-w-56">
                      <span class="truncate font-medium">{o.name}</span>
                      {#if o.kind === 'warehouse'}<span class="text-xs text-muted-foreground"
                          >{m.hq_kind_warehouse()}</span
                        >{/if}
                    </span>
                  </Table.Head>
                  <Table.Cell numeric>
                    <span class="flex flex-col items-end">
                      <span data-open-pos>{count(o.openPos)}</span>
                      {#if d.money}<span class="text-xs text-muted-foreground"
                          >{money(o.openPoValue, o.currency)}</span
                        >{/if}
                      <span class="text-xs text-muted-foreground"
                        >{m.hq_pu_po_detail({
                          approval: String(o.awaitingApproval),
                          late: String(o.overduePos),
                          drafts: String(o.draftPos),
                        })}</span
                      >
                    </span>
                  </Table.Cell>
                  <Table.Cell numeric>
                    <span class="flex flex-col items-end">
                      {#if d.money}<span>{money(o.receiptsToBillValue, o.currency)}</span>{/if}
                      <span class={d.money ? 'text-xs text-muted-foreground' : ''}
                        >{o.oldestReceiptToBill
                          ? m.hq_pu_bill_detail({
                              count: String(o.receiptsToBill),
                              date: formatDate(o.oldestReceiptToBill),
                            })
                          : count(o.receiptsToBill)}</span
                      >
                    </span>
                  </Table.Cell>
                  <Table.Cell numeric>
                    <span class="flex flex-col items-end">
                      {#if d.money}<span data-balance>{money(o.balance, o.currency)}</span>{/if}
                      <span class={d.money ? 'text-xs text-muted-foreground' : ''}
                        >{m.hq_pu_owed_detail({ count: String(o.suppliersOwed) })}</span
                      >
                    </span>
                  </Table.Cell>
                  <Table.Cell numeric>
                    {#if d.money}
                      <span class={Number(o.overdue) > 0 ? 'text-warning-soft-foreground' : ''}
                        >{money(o.overdue, o.currency)}</span
                      >
                    {:else}
                      {count(o.suppliersOverdue)}
                    {/if}
                  </Table.Cell>
                  {#if d.money}<Table.Cell numeric>{money(o.advances, o.currency)}</Table.Cell>{/if}
                  <Table.Cell>
                    {#if payables || orders}
                      <span class="flex justify-end gap-1">
                        {#if orders}<Button
                            size="sm"
                            variant="ghost"
                            href={orders}
                            aria-label={m.hq_pu_pos_named({ name: o.name })}>{m.hq_pu_pos()}</Button
                          >{/if}
                        {#if payables}<Button
                            size="sm"
                            variant="ghost"
                            href={payables}
                            aria-label={m.hq_pu_payables_named({ name: o.name })}
                            >{m.hq_pu_payables()}</Button
                          >{/if}
                      </span>
                    {/if}
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        {/if}

        {#if d.centralPos.length > 0 || d.outlets.some((o) => o.kind === 'warehouse')}
          <HqCentralPos pos={d.centralPos} />
        {/if}

        <p class="text-[0.8125rem] text-muted-foreground">{m.hq_pu_note()}</p>

        {#if d.consoleOnly.length > 0}
          <section
            aria-labelledby="hq-pu-console"
            class="flex flex-col gap-2"
            data-testid="hq-console-only"
          >
            <h2 id="hq-pu-console" class="text-sm font-medium text-foreground">
              {m.hq_pu_console_title()}
            </h2>
            <p class="text-sm text-muted-foreground">{m.hq_pu_console_body()}</p>
            <ul class="flex flex-col divide-y border-y">
              {#each d.consoleOnly as o (o.businessId)}
                <li class="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
                  <span class="truncate text-muted-foreground">{o.name}</span>
                  <Badge>{m.hq_pu_console_badge()}</Badge>
                </li>
              {/each}
            </ul>
          </section>
        {/if}
        <NotCoveredList outlets={d.notCovered} />
      </div>
    {/snippet}
  </SectionView>
{/if}
