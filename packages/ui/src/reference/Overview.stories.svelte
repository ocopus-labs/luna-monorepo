<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Button from '../button/Button.svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import Icon from '../icons/Icon.svelte';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import { renderSnippet } from '../data-table';
  import type { ColumnDef } from '@tanstack/table-core';
  import RefTable from './RefTable.svelte';
  import BarList from '../charts/BarList.svelte';
  import Sparkline from '../charts/Sparkline.svelte';
  import {
    ActionList,
    Cell,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    Section,
    countText,
    moneyText,
    type ActionItem,
  } from '../page';
  import RefShell from './RefShell.svelte';
  import { OWNER, STORE_BUSINESS, storeNav } from './shell-data';
  import {
    HOME,
    HOME_EMPTY_DAY,
    HOME_FIRST_RUN,
    OUTLETS_TODAY,
    OUTLETS_TOTAL,
    type Home,
    type OutletToday,
  } from './dashboard-data';

  /**
   * Overview archetype: the store Dashboard (UI-0 score 3, priority upside
   * down). See docs/frontend/design/archetypes.md §1 Overview.
   */
  const { Story } = defineMeta({
    title: 'Reference/Overview (Store dashboard)',
    parameters: { layout: 'fullscreen' },
  });

  type Recent = Home['recentOrders'][number];
  interface View {
    home: Home;
    status?: 'data' | 'loading' | 'partial-error';
    hq?: boolean;
  }

  const rupees = (v: number | null) => moneyText(v, 'INR', { compactFrom: Infinity });
  const time = (iso: string) =>
    new Date(iso).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  const longDay = (iso: string) =>
    new Date(iso).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  const pct = (a: number, b: number) => Math.round(((a - b) / b) * 100);

  function actions(h: Home): ActionItem[] {
    const l = h.live;
    const items: ActionItem[] = [];
    if (l.lowStock.out)
      items.push({
        id: 'stock',
        icon: 'inventory',
        tone: 'attention',
        title: `${l.lowStock.out} products are out of stock`,
        detail: l.lowStock.withoutLevels
          ? 'No reorder levels are set, so nothing is reordered on its own'
          : l.lowStock.items[0],
        href: '#stock',
        action: 'Set levels',
      });
    if (l.approvals.expenses)
      items.push({
        id: 'exp',
        icon: 'approval',
        tone: 'attention',
        title: `${l.approvals.expenses} expense waiting for you`,
        detail: 'Tailoring thread, ₹1,240 · from Arjun',
        href: '#exp',
        action: 'Review',
      });
    if (l.transfers.incoming)
      items.push({
        id: 'tr',
        icon: 'transfer',
        title: `${l.transfers.incoming} delivery on its way from ${l.transfers.from}`,
        detail: '86 pcs · expected tomorrow',
        href: '#tr',
        action: 'Open',
      });
    if (l.alterations.dueToday)
      items.push({
        id: 'alt',
        icon: 'alterations',
        title: `${l.alterations.dueToday} alterations due today`,
        detail: 'Both ready for pickup after 5 pm',
        href: '#alt',
        action: 'Open',
      });
    if (l.drawer)
      items.push({
        id: 'drawer',
        icon: 'cash',
        title: `Cash drawer open since ${time(l.drawer.openedAt)}`,
        detail: `${rupees(l.drawer.expected)?.short} expected · opened by ${l.drawer.openedBy}`,
        href: '#drawer',
        action: 'Count',
      });
    items.push({
      id: 'duty',
      icon: 'attendance',
      title: l.onDuty.count ? `${l.onDuty.names.join(', ')} on duty` : 'Nobody has clocked in',
      href: '#team',
      action: l.onDuty.count ? null : 'Team',
    });
    return items;
  }
</script>

<script lang="ts">
  const recentColumns: ColumnDef<Recent>[] = [
    {
      accessorKey: 'dailyNumber',
      header: 'Bill',
      meta: { primary: true, label: 'Bill' },
      cell: ({ row }) => `#${row.original.dailyNumber}`,
    },
    {
      id: 'who',
      header: 'Customer',
      cell: ({ row }) => renderSnippet(whoCell, row.original),
    },
    {
      accessorKey: 'total',
      header: 'Amount',
      meta: { numeric: true, label: 'Amount' },
      cell: ({ row }) => renderSnippet(amountCell, row.original),
    },
  ];
  const outletColumns: ColumnDef<OutletToday>[] = [
    {
      accessorKey: 'name',
      header: 'Outlet',
      meta: { primary: true, label: 'Outlet' },
      cell: ({ row }) => renderSnippet(outletCell, row.original),
    },
    {
      id: 'share',
      header: () => '',
      enableSorting: false,
      meta: { label: 'Share of net sales', headerClass: 'w-[36%]' },
      cell: ({ row }) => renderSnippet(shareCell, row.original),
    },
    {
      accessorKey: 'bills',
      header: 'Bills',
      meta: { numeric: true, label: 'Bills' },
      cell: ({ row }) => countText(row.original.bills),
    },
    {
      accessorKey: 'netSales',
      header: 'Net sales',
      meta: { numeric: true, label: 'Net sales' },
      cell: ({ row }) => rupees(row.original.netSales)?.short ?? '—',
    },
  ];
</script>

{#snippet whoCell(o: Recent)}
  <Cell
    value={o.customer ?? 'Walk-in'}
    quiet={!o.customer}
    sub={`${time(o.createdAt)} · ${o.method}`}
  />
{/snippet}

{#snippet amountCell(o: Recent)}
  <Cell
    numeric
    value={rupees(o.total)?.short}
    sub={o.status === 'refunded' ? 'Refunded' : null}
    tone={o.status === 'refunded' ? 'destructive' : 'default'}
  />
{/snippet}

{#snippet outletCell(o: OutletToday)}
  <span class="flex items-baseline gap-2">
    {o.name}
    {#if o.current}<span class="text-xs font-normal text-muted-foreground">this store</span>{/if}
    {#if !o.isOpenNow}<span class="text-xs font-normal text-muted-foreground">closed</span>{/if}
  </span>
{/snippet}

{#snippet shareCell(o: OutletToday)}
  <span aria-hidden="true" class="block h-1.5 min-w-24 rounded-full bg-muted">
    <span
      class={['block h-full rounded-full', o.current ? 'bg-chart-1' : 'bg-chart-8/60']}
      style:width={`${((o.netSales ?? 0) / 64210) * 100}%`}
    ></span>
  </span>
{/snippet}

{#snippet header(h: Home, loading = false)}
  {@const fresh = !h.firstOrderAt}
  <PageHeader title={STORE_BUSINESS.name}>
    {#snippet leading()}
      <span
        class="flex size-14 items-center justify-center rounded-2xl bg-primary text-2xl font-semibold text-primary-foreground"
        >T</span
      >
    {/snippet}
    {#snippet meta()}
      {#if loading}
        <Skeleton class="h-4 w-56" />
      {:else}
        <span>{longDay(h.asOf)}</span>
        <span aria-hidden="true">·</span>
        <span
          >{fresh
            ? 'No sales yet'
            : h.isToday
              ? `Open since 10:00 · updated ${time(h.asOf)}`
              : 'Closed all day'}</span
        >
      {/if}
    {/snippet}
    {#snippet actions()}
      {#if !fresh}
        <div class="flex items-center rounded-lg border bg-card">
          <IconButton icon="chevron-left" label="Previous day" size="sm" />
          <Button variant="ghost" size="sm" class="px-2"
            ><Icon name="date" size={16} />{h.isToday ? 'Today' : longDay(h.asOf)}</Button
          >
          <IconButton icon="chevron-right" label="Next day" size="sm" disabled={h.isToday} />
        </div>
        <Button><Icon name="plus" size={16} />New sale</Button>
      {/if}
    {/snippet}
  </PageHeader>
{/snippet}

{#snippet hourBars(h: Home)}
  {@const max = Math.max(...h.hours.buckets.flatMap((b) => [b.orders, b.previousOrders]), 1)}
  <div class="flex flex-col gap-1.5" aria-hidden="true">
    <div class="flex h-16 items-end gap-1">
      {#each h.hours.buckets as b (b.hour)}
        {@const future = h.hours.currentHour !== null && b.hour > h.hours.currentHour}
        <span class="relative flex h-full flex-1 items-end">
          <span
            class="absolute inset-x-0 bottom-0 rounded-[3px] hatch text-muted-foreground/45"
            style:height={`${(b.previousOrders / max) * 100}%`}
          ></span>
          {#if !future && b.orders > 0}
            <span
              class="relative w-full rounded-[3px] bg-chart-1"
              style:height={`${(b.orders / max) * 100}%`}
            ></span>
          {/if}
        </span>
      {/each}
    </div>
    <div class="flex justify-between text-[0.6875rem] text-muted-foreground tabular-nums">
      <span>10 am</span><span>1 pm</span><span>4 pm</span><span>7 pm</span><span>9 pm</span>
    </div>
  </div>
{/snippet}

{#snippet sales(h: Home, failed: boolean)}
  {@const s = h.sales}
  <KpiGrid label="Today’s sales" stack>
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label="Net sales"
        value={failed ? null : (rupees(s?.netSales ?? null)?.short ?? null)}
        exact={failed ? null : (moneyText(s?.netSales ?? null, 'INR')?.exact ?? null)}
        onRetry={() => {}}
        delta={!failed && s?.previousNetSales
          ? {
              text: `${pct(s.netSales, s.previousNetSales) > 0 ? '+' : ''}${pct(s.netSales, s.previousNetSales)}% vs last Wed at this time`,
              tone: s.netSales >= s.previousNetSales ? 'success' : 'destructive',
              direction: s.netSales >= s.previousNetSales ? 'up' : 'down',
            }
          : null}
      >
        {#if !failed}
          {@render hourBars(h)}
          <span class="mt-2 flex gap-4 text-xs text-muted-foreground">
            <span class="flex items-center gap-1.5"
              ><span class="size-2.5 rounded-[2px] bg-chart-1"></span>Bills today</span
            >
            <span class="flex items-center gap-1.5"
              ><span class="size-2.5 rounded-[2px] hatch text-muted-foreground/60"></span>Last
              Wednesday</span
            >
          </span>
        {/if}
      </Kpi>
    {/snippet}
    <Kpi
      label="Bills"
      value={countText(s?.bills)}
      delta={s?.previousBills
        ? {
            text: `${s.bills - s.previousBills > 0 ? '+' : ''}${s.bills - s.previousBills} vs last Wed`,
            tone: s.bills >= s.previousBills ? 'success' : 'destructive',
            direction: s.bills >= s.previousBills ? 'up' : 'down',
          }
        : null}
      action={{ href: '#orders', label: 'All orders' }}
    >
      <Sparkline
        values={h.hours.buckets
          .filter((b) => b.hour <= (h.hours.currentHour ?? 23))
          .map((b) => b.orders)}
        class="h-6 w-full"
      />
    </Kpi>
    <Kpi
      label="Average bill"
      value={rupees(s?.averageBill ?? null)?.short ?? null}
      exact={moneyText(s?.averageBill ?? null, 'INR', { compactFrom: Infinity, minor: true })
        ?.exact}
      delta={s?.previousAverageBill
        ? {
            text: `${pct(s.averageBill, s.previousAverageBill)}% vs ${rupees(s.previousAverageBill)?.short}`,
            tone: 'neutral',
            direction: s.averageBill >= s.previousAverageBill ? 'up' : 'down',
          }
        : null}
    >
      <MiniBar
        label="Bills by size"
        segments={s
          ? [
              {
                id: 's',
                label: 'Under ₹1,000',
                value: s.billSizes.under1k,
                display: String(s.billSizes.under1k),
                tone: 1,
                hatched: true,
              },
              {
                id: 'm',
                label: '₹1,000–3,000',
                value: s.billSizes.to3k,
                display: String(s.billSizes.to3k),
                tone: 1,
              },
              {
                id: 'l',
                label: 'Over ₹3,000',
                value: s.billSizes.over3k,
                display: String(s.billSizes.over3k),
                tone: 3,
              },
            ]
          : []}
      />
    </Kpi>
    <Kpi
      label="Pieces sold"
      value={countText(s?.itemsSold)}
      sub={s?.piecesReturned
        ? `${s.piecesReturned} returned today · 5 this week`
        : '5 returned this week'}
      action={{ href: '#returns', label: 'Returns' }}
    >
      <MiniBar
        label="Pieces sold and returned today"
        segments={s
          ? [
              {
                id: 'kept',
                label: 'Kept',
                value: s.itemsSold - s.piecesReturned,
                display: String(s.itemsSold - s.piecesReturned),
                tone: 1,
              },
              {
                id: 'ret',
                label: 'Returned',
                value: s.piecesReturned,
                display: String(s.piecesReturned),
                tone: 'warning',
              },
            ]
          : []}
      />
    </Kpi>
    <Kpi
      label="Paid by UPI"
      value={s && s.netSales ? `${Math.round((s.paidBy.upi / s.netSales) * 100)}%` : '—'}
      sub={s ? `${rupees(s.paidBy.upi)?.short} of ${rupees(s.netSales)?.short}` : null}
      action={{ href: '#drawer', label: 'Cash drawer' }}
    >
      <MiniBar
        label="Net sales by how it was paid"
        segments={s
          ? [
              {
                id: 'upi',
                label: 'UPI',
                value: s.paidBy.upi,
                display: rupees(s.paidBy.upi)?.short ?? '',
                tone: 1,
              },
              {
                id: 'card',
                label: 'Card',
                value: s.paidBy.card,
                display: rupees(s.paidBy.card)?.short ?? '',
                tone: 3,
              },
              {
                id: 'cash',
                label: 'Cash',
                value: s.paidBy.cash,
                display: rupees(s.paidBy.cash)?.short ?? '',
                tone: 2,
              },
            ]
          : []}
      />
    </Kpi>
  </KpiGrid>
{/snippet}

{#snippet recent(h: Home)}
  <Section title="Recent sales" id="recent">
    {#snippet actions()}
      <Button variant="ghost" size="sm" href="#orders"
        >All orders<Icon name="chevron-right" size={16} /></Button
      >
    {/snippet}
    <RefTable
      label="Recent sales"
      rows={h.recentOrders}
      getRowId={(o) => o.id}
      columns={recentColumns}
      rowHref={() => '#order'}
    />
  </Section>
{/snippet}

{#snippet outlets()}
  <Section
    id="outlets"
    title="All outlets today"
    description={`${rupees(OUTLETS_TOTAL)?.short} net sales across 8 outlets, as of 14:32.`}
  >
    {#snippet actions()}
      <Button variant="ghost" size="sm" href="#compare"
        >Compare<Icon name="chevron-right" size={16} /></Button
      >
    {/snippet}
    <RefTable
      label="Outlets today"
      rows={OUTLETS_TODAY}
      getRowId={(o) => o.businessId}
      columns={outletColumns}
      features={{ sorting: true }}
      stickyFirstColumn
      rowHref={() => '#outlet'}
    />
  </Section>
{/snippet}

{#snippet loaded(view: View)}
  {@const h = view.home}
  <div class="grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
    <div class="flex min-w-0 flex-col gap-10">
      {@render sales(h, view.status === 'partial-error')}
      <Section title="Top products" id="top">
        <BarList
          label="Top products today"
          total={h.topItemsTotalQuantity}
          items={h.topItems.map((i) => ({
            id: i.key,
            label: i.name,
            value: i.quantity,
            display: `${i.quantity} pcs`,
            tone: 1,
          }))}
        />
      </Section>
      {#if view.hq}{@render outlets()}{/if}
    </div>
    <div class="flex min-w-0 flex-col gap-10">
      <Section title="Needs you" id="now" class="xl:pt-1">
        <ActionList label="Needs you" items={actions(h)} />
      </Section>
      {@render recent(h)}
    </div>
  </div>
{/snippet}

{#snippet page(view: View)}
  <RefShell business={STORE_BUSINESS} nav={storeNav('Dashboard')} navLabel="Store" user={OWNER}>
    <div class="flex flex-col gap-10" aria-busy={view.status === 'loading'}>
      {@render header(view.home, view.status === 'loading')}
      {#if view.status === 'loading'}
        <div class="grid gap-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
          <KpiGrid label="Today’s sales" stack>
            {#snippet lead()}
              <Kpi emphasis="lead" label="Net sales" value="" loading>
                <Skeleton class="h-16 w-full" />
              </Kpi>
            {/snippet}
            <Kpi label="Bills" value="" loading />
            <Kpi label="Average bill" value="" loading />
            <Kpi label="Pieces sold" value="" loading />
            <Kpi label="Paid by UPI" value="" loading />
          </KpiGrid>
          <div class="flex flex-col divide-y">
            {#each [0, 1, 2, 3] as i (i)}
              <div class="flex h-16 items-center gap-3">
                <Skeleton class="size-9 rounded-xl" />
                <div class="flex flex-1 flex-col gap-1.5">
                  <Skeleton class="h-4 w-40" /><Skeleton class="h-3 w-28" />
                </div>
              </div>
            {/each}
          </div>
        </div>
      {:else if !view.home.firstOrderAt}
        <PageEmpty
          kind="first-run"
          icon="pos"
          title="Your first sale shows up here"
          description="Today’s sales, what’s selling and what needs you appear on this page once the till takes a bill."
        >
          {#snippet actions()}
            <Button><Icon name="pos" size={16} />Open the POS</Button>
            <Button variant="ghost">Import products</Button>
          {/snippet}
          {#snippet preview()}
            <ol class="flex flex-col divide-y rounded-2xl border text-foreground">
              {#each [{ t: 'Add your products', d: '40 products · 212 sizes and colours', done: true }, { t: 'Set up GST and the bill', d: 'GSTIN 27ABCDE1234F1Z5', done: true }, { t: 'Open the cash drawer', d: 'Count the float before the first sale', done: false }, { t: 'Make your first sale', d: 'From the POS, or scan a tag', done: false }] as step, i (step.t)}
                <li class="flex items-center gap-3 px-4 py-3">
                  <span
                    class={[
                      'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                      step.done
                        ? 'bg-success-soft text-success-soft-foreground'
                        : 'border text-muted-foreground',
                    ]}
                  >
                    {#if step.done}<Icon name="check" size={16} />{:else}{i + 1}{/if}
                  </span>
                  <span class="flex flex-col">
                    <span class={['text-sm font-medium', step.done && 'text-muted-foreground']}
                      >{step.t}</span
                    >
                    <span class="text-xs text-muted-foreground">{step.d}</span>
                  </span>
                </li>
              {/each}
            </ol>
          {/snippet}
        </PageEmpty>
      {:else if !view.home.sales?.bills}
        <PageEmpty
          kind="filtered"
          icon="date"
          title={`No sales on ${longDay(view.home.asOf)}`}
          description="The store was closed or nothing was billed that day."
        >
          {#snippet actions()}
            <Button variant="outline" size="sm">Back to today</Button>
          {/snippet}
        </PageEmpty>
      {:else}
        {@render loaded(view)}
      {/if}
    </div>
  </RefShell>
{/snippet}

<Story name="Loaded (store owner)">
  {#snippet template()}{@render page({ home: HOME })}{/snippet}
</Story>

<Story name="HQ multi-outlet (franchise owner)">
  {#snippet template()}{@render page({ home: HOME, hq: true })}{/snippet}
</Story>

<Story name="First run">
  {#snippet template()}{@render page({ home: HOME_FIRST_RUN })}{/snippet}
</Story>

<Story name="Filtered empty (a past day)">
  {#snippet template()}{@render page({ home: HOME_EMPTY_DAY })}{/snippet}
</Story>

<Story name="Loading">
  {#snippet template()}{@render page({ home: HOME, status: 'loading' })}{/snippet}
</Story>

<Story name="Error (one figure failed)">
  {#snippet template()}{@render page({ home: HOME, status: 'partial-error' })}{/snippet}
</Story>
