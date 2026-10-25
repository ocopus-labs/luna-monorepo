<script lang="ts">
  import { formatDate, type HqChange, type HqComparison } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Badge, StatStrip, Table, type Stat } from '@ocopus/ui';
  import { changeView, count, money, share, statDelta } from './format';

  /**
   * One HQ comparison (RX-37 `today` and `compare`, franchise-plan §2.3):
   * per currency, the KPIs and a row per outlet with its change against the
   * comparison window, its share of that currency's net sales and its rank.
   * Nothing is added across currencies. Without revenue visibility (`money`
   * false) only order counts show. A partial row (range still open, or the
   * outlet joined inside the comparison window) is marked, since its change
   * isn't like for like.
   */
  interface Props {
    data: HqComparison;
    /** "vs last Tue" / "vs previous 7 days": the change column's header. */
    changeLabel: string;
    /** The block's test id (and the currency headings' id prefix). */
    testid?: string;
  }

  let { data, changeLabel, testid = 'hq-compare' }: Props = $props();
  const multi = $derived(data.currencies.length > 1);

  /** Orders are counts: summing them across outlets of a currency is safe. */
  function ordersOf(outlets: HqComparison['currencies'][number]['outlets']): {
    now: number;
    change: HqChange;
  } {
    const now = outlets.reduce((s, o) => s + o.orders, 0);
    const previous = outlets.reduce((s, o) => s + o.ordersChange.previous, 0);
    const change = now - previous;
    return {
      now,
      change: {
        previous,
        change,
        changePct: previous === 0 ? null : Math.round((change / previous) * 1000) / 10,
      },
    };
  }

  function stats(c: HqComparison['currencies'][number]): Stat[] {
    const orders = ordersOf(c.outlets);
    const ordersStat: Stat = {
      id: 'orders',
      label: m.hq_kpi_orders(),
      value: count(orders.now),
      delta: statDelta(orders.change),
    };
    if (!data.money || !c.sales) return [ordersStat];
    return [
      {
        id: 'net',
        label: m.hq_kpi_net_sales(),
        value: money(c.sales.netSales, c.currency),
        delta: statDelta(c.change?.netSales),
      },
      {
        id: 'bills',
        label: m.hq_kpi_bills(),
        value: count(c.sales.bills),
        delta: statDelta(c.change?.bills),
      },
      {
        id: 'aov',
        label: m.hq_kpi_average_bill(),
        value: money(c.sales.averageBill, c.currency),
        delta: statDelta(c.change?.averageBill),
      },
      ordersStat,
    ];
  }
</script>

<div class="flex flex-col gap-10" data-testid={testid}>
  {#each data.currencies as c (c.currency)}
    <section
      class="flex flex-col gap-6"
      aria-labelledby={multi ? `${testid}-${c.currency}` : undefined}
      data-currency={c.currency}
    >
      {#if multi}
        <h2 id="{testid}-{c.currency}" class="text-sm font-medium text-muted-foreground">
          {m.hq_currency_heading({ currency: c.currency })}
        </h2>
      {/if}
      <StatStrip stats={stats(c)} />
      <Table.Root label={m.hq_outlets_table({ currency: c.currency })}>
        <Table.Header>
          <Table.Row>
            <Table.Head
              class="sticky left-0 z-10 bg-background shadow-[inset_-1px_0_0_var(--border)]"
              >{m.hq_col_outlet()}</Table.Head
            >
            <Table.Head numeric>{m.hq_col_orders()}</Table.Head>
            {#if data.money}
              <Table.Head numeric>{m.hq_col_net_sales()}</Table.Head>
            {/if}
            <Table.Head numeric>{changeLabel}</Table.Head>
            {#if data.money}
              <Table.Head numeric>{m.hq_col_bills()}</Table.Head>
              <Table.Head numeric>{m.hq_col_average_bill()}</Table.Head>
              <Table.Head numeric>{m.hq_col_refunds()}</Table.Head>
              <Table.Head numeric>{m.hq_col_share()}</Table.Head>
            {/if}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each c.outlets as o (o.businessId)}
            {@const ch = data.money ? changeView(o.change?.netSales) : changeView(o.ordersChange)}
            <Table.Row>
              <Table.Head
                scope="row"
                class="sticky left-0 z-10 h-14 bg-background text-sm font-normal whitespace-normal text-foreground shadow-[inset_-1px_0_0_var(--border)]"
              >
                <span class="flex max-w-40 min-w-0 flex-col gap-1 sm:max-w-56">
                  <span class="truncate font-medium text-foreground" data-outlet-name>{o.name}</span
                  >
                  {#if o.partial || o.coverage === 'grace'}
                    <span class="flex flex-wrap gap-1">
                      {#if o.partial}<Badge tone="neutral">{m.hq_badge_partial()}</Badge>{/if}
                      {#if o.coverage === 'grace'}
                        <Badge tone="warning"
                          >{o.graceUntil
                            ? m.hq_badge_grace_until({ date: formatDate(o.graceUntil) })
                            : m.hq_badge_grace()}</Badge
                        >
                      {/if}
                    </span>
                  {/if}
                </span>
              </Table.Head>
              <Table.Cell numeric>{count(o.orders)}</Table.Cell>
              {#if data.money}
                <Table.Cell numeric data-net-sales
                  >{money(o.sales?.netSales, c.currency)}</Table.Cell
                >
              {/if}
              <Table.Cell numeric>
                {#if ch}
                  <span
                    class={ch.tone === 'success'
                      ? 'text-success'
                      : ch.tone === 'destructive'
                        ? 'text-destructive'
                        : 'text-muted-foreground'}>{ch.text}</span
                  >
                {:else}—{/if}
              </Table.Cell>
              {#if data.money}
                <Table.Cell numeric>{o.sales ? count(o.sales.bills) : '—'}</Table.Cell>
                <Table.Cell numeric>{money(o.sales?.averageBill, c.currency)}</Table.Cell>
                <Table.Cell numeric>{money(o.sales?.refunds, c.currency)}</Table.Cell>
                <Table.Cell numeric>{share(o.sharePct)}</Table.Cell>
              {/if}
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    </section>
  {/each}
</div>
