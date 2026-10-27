<script lang="ts">
  import {
    fetchHqStockHealth,
    hqKeys,
    toSectionState,
    type HqStockHealthOutlet,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { getLocale } from '@ocopus/i18n/runtime';
  import { Skeleton, Table } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { count } from './format';
  import HqOutletList, { type HqOutletListRow } from './HqOutletList.svelte';

  /**
   * HQ stock health (RX-43 `hq/stock-health`): per covered outlet, items
   * out of stock, low or over against the outlet's own reorder levels
   * (RX-47) and the transfers on their way in. Quantities only. Its own
   * section: a failure here never hides the stock grid below.
   */
  interface Props {
    franchiseId: string;
  }
  let { franchiseId }: Props = $props();
  const client = browserStaffClient();

  const query = createQuery(() => ({
    queryKey: hqKeys.stockHealth(franchiseId),
    queryFn: () => fetchHqStockHealth(client, franchiseId),
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(query, {
      isEmpty: (d) => d.outlets.length === 0 && d.notCovered.length === 0,
    }),
  );

  const NAMES = 3;
  function names(o: HqStockHealthOutlet, state: 'low' | 'over'): string | null {
    const total = state === 'low' ? o.low : o.over;
    if (total === 0) return null;
    const items = o.lines.filter((l) => l.state === state).map((l) => l.name);
    // Low items fill the listed lines first: the overs may not have come.
    if (!items.length) return m.hq_sh_count_only({ count: String(total) });
    const shown = new Intl.ListFormat(getLocale(), { style: 'narrow' }).format(
      items.slice(0, NAMES),
    );
    const more = total - Math.min(items.length, NAMES);
    return more > 0 ? m.hq_sh_items_more({ items: shown, more: String(more) }) : shown;
  }

  /** The table as phone rows (QA HQ-2): the same figures, stacked. */
  function phoneRows(outlets: readonly HqStockHealthOutlet[]): HqOutletListRow[] {
    return outlets.map((o) => {
      const low = names(o, 'low');
      const over = names(o, 'over');
      return {
        id: o.businessId,
        name: o.name,
        note: [
          ...(o.rules === 0 ? [m.hq_sh_no_rules()] : []),
          ...(low ? [m.hq_sh_low_items({ items: low })] : []),
          ...(over ? [m.hq_sh_over_items({ items: over })] : []),
        ],
        fields: [
          {
            id: 'out',
            label: m.hq_sh_col_out(),
            value: count(o.outOfStock),
            tone: o.outOfStock > 0 ? 'destructive' : null,
          },
          {
            id: 'low',
            label: m.hq_sh_col_low(),
            value: count(o.low),
            tone: o.low > 0 ? 'warning' : null,
          },
          { id: 'over', label: m.hq_sh_col_over(), value: count(o.over) },
          { id: 'coming', label: m.hq_sh_col_coming(), value: count(o.inboundTransfers) },
        ],
      };
    });
  }
</script>

<section
  aria-labelledby="hq-stock-health"
  class="flex flex-col gap-3"
  data-testid="hq-stock-health"
>
  <div class="flex flex-col gap-1">
    <h2 id="hq-stock-health" class="text-[0.9375rem] font-semibold text-foreground">
      {m.hq_sh_title()}
    </h2>
    <p class="text-sm text-muted-foreground">{m.hq_sh_lead()}</p>
  </div>
  <SectionView
    state={section}
    noun={m.hq_sh_title()}
    onRetry={() => query.refetch()}
    retrying={query.isFetching}
    level={3}
  >
    {#snippet loading()}
      <div class="divide-y border-y" aria-hidden="true">
        {#each [0, 1, 2] as i (i)}
          <div class="flex items-center gap-4 py-3">
            <Skeleton class="h-4 w-40" /><Skeleton class="ml-auto h-4 w-24" />
          </div>
        {/each}
      </div>
    {/snippet}
    {#snippet empty()}
      <p class="text-sm text-muted-foreground">{m.hq_no_outlets_title()}</p>
    {/snippet}
    {#snippet data(d)}
      <div class="flex flex-col gap-3">
        {#if d.outlets.length > 0}
          <HqOutletList
            rows={phoneRows(d.outlets)}
            label={m.hq_sh_table()}
            testid="hq-stock-health-list"
          />
          <Table.Root class="max-sm:hidden" label={m.hq_sh_table()}>
            <Table.Header>
              <Table.Row>
                <Table.Head
                  class="sticky left-0 z-10 bg-background shadow-[inset_-1px_0_0_var(--border)]"
                  >{m.hq_col_outlet()}</Table.Head
                >
                <Table.Head numeric>{m.hq_sh_col_out()}</Table.Head>
                <Table.Head numeric>{m.hq_sh_col_low()}</Table.Head>
                <Table.Head numeric>{m.hq_sh_col_over()}</Table.Head>
                <Table.Head numeric>{m.hq_sh_col_coming()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each d.outlets as o (o.businessId)}
                {@const low = names(o, 'low')}
                {@const over = names(o, 'over')}
                <Table.Row data-outlet={o.businessId}>
                  <Table.Head
                    scope="row"
                    class="sticky left-0 z-10 h-14 bg-background text-sm font-normal whitespace-normal text-foreground shadow-[inset_-1px_0_0_var(--border)]"
                  >
                    <span class="flex max-w-48 min-w-0 flex-col sm:max-w-72">
                      <span class="truncate font-medium">{o.name}</span>
                      {#if o.rules === 0}
                        <span class="text-xs text-muted-foreground">{m.hq_sh_no_rules()}</span>
                      {/if}
                      {#if low}<span class="truncate text-xs text-muted-foreground"
                          >{m.hq_sh_low_items({ items: low })}</span
                        >{/if}
                      {#if over}<span class="truncate text-xs text-muted-foreground"
                          >{m.hq_sh_over_items({ items: over })}</span
                        >{/if}
                    </span>
                  </Table.Head>
                  <Table.Cell numeric
                    ><span class={o.outOfStock > 0 ? 'text-destructive' : ''}
                      >{count(o.outOfStock)}</span
                    ></Table.Cell
                  >
                  <Table.Cell numeric
                    ><span class={o.low > 0 ? 'text-warning-soft-foreground' : ''} data-low
                      >{count(o.low)}</span
                    ></Table.Cell
                  >
                  <Table.Cell numeric>{count(o.over)}</Table.Cell>
                  <Table.Cell numeric>{count(o.inboundTransfers)}</Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        {/if}
        {#if d.notCovered.length > 0}
          <p class="text-[0.8125rem] text-muted-foreground" data-testid="hq-sh-not-checked">
            {m.hq_sh_not_checked({
              names: new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(
                d.notCovered.map((o) => o.name),
              ),
            })}
          </p>
        {/if}
      </div>
    {/snippet}
  </SectionView>
</section>
