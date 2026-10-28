<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import SegmentedControl from '../segmented-control/SegmentedControl.svelte';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import ErrorState from '../error-state/ErrorState.svelte';
  import StatusBadge from '../badge/StatusBadge.svelte';
  import { renderSnippet } from '../data-table';
  import type { ColumnDef } from '@tanstack/table-core';
  import OutletsTable from './OutletsTable.svelte';
  import RefTable from './RefTable.svelte';
  import {
    BucketBar,
    Cell,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    Section,
    allZero,
    countText,
    moneyText,
    type Bucket,
    type MiniSegment,
  } from '../page';
  import RefShell from './RefShell.svelte';
  import { HQ_BUSINESS, HQ_NAV, OWNER } from './shell-data';
  import {
    PURCHASING,
    PURCHASING_CALM,
    PURCHASING_COUNTS,
    PURCHASING_FIRST_RUN,
    PURCHASING_PARTLY_COVERED,
    type Purchasing,
    type CentralPo,
    type PurchasingOutlet,
  } from './purchasing-data';

  /**
   * Report archetype: HQ › Purchasing (UI-0 score 1). See
   * docs/frontend/design/archetypes.md §1 Report.
   */
  const { Story } = defineMeta({
    title: 'Reference/Report (HQ Purchasing)',
    parameters: { layout: 'fullscreen' },
  });

  type Filter = 'all' | 'attention' | 'warehouses';
  interface View {
    data: Purchasing;
    status?: 'data' | 'loading' | 'error';
    filter?: Filter;
  }

  const day = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
  const time = (iso: string) =>
    new Date(iso).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  const compact = (v: string | null) => moneyText(v, 'INR');
  const n = (v: string | null) => Number(v ?? 0);

  type Part = { value: string; count: number };
  type Tone = MiniSegment['tone'];
  /** A money part of a context bar. */
  const part = (id: string, label: string, p: Part, tone: Tone, hatched = false) => ({
    id,
    label,
    value: n(p.value),
    display: compact(p.value)?.short ?? '',
    tone,
    hatched,
  });
  /** A count part, for roles that see no money. */
  const count = (id: string, label: string, p: Part, tone: Tone, hatched = false) => ({
    id,
    label,
    value: p.count,
    display: countText(p.count),
    tone,
    hatched,
  });
  /** Advances split by age: recent hatched, over 30 days in warning. */
  function advanceParts(total: string, old: string): MiniSegment[] {
    const recent = String(n(total) - n(old));
    return [
      part('recent', 'Under 30 days', { value: recent, count: 0 }, 1, true),
      part('old', 'Over 30 days', { value: old, count: 0 }, 'warning'),
    ];
  }
  const daysSince = (asOf: string, iso: string | null) =>
    iso ? Math.floor((Date.parse(asOf) - Date.parse(iso)) / 86_400_000) : 0;

  function isQuiet(o: PurchasingOutlet): boolean {
    return (
      o.openPos === 0 &&
      o.receiptsToBill === 0 &&
      o.suppliersOwed === 0 &&
      o.draftPos === 0 &&
      allZero([o.balance, o.advances])
    );
  }
  function firstRun(d: Purchasing): boolean {
    const c = d.currencies[0];
    return (
      d.money &&
      allZero([c?.balance, c?.openPoValue, c?.receiptsToBillValue]) &&
      d.outlets.every(isQuiet)
    );
  }
  function needsAttention(o: PurchasingOutlet): boolean {
    return o.awaitingApproval > 0 || o.overduePos > 0 || o.suppliersOverdue > 0;
  }
  function visible(d: Purchasing, f: Filter): PurchasingOutlet[] {
    return d.outlets.filter(
      (o) =>
        !isQuiet(o) &&
        (f === 'all' ||
          (f === 'attention' && needsAttention(o)) ||
          (f === 'warehouses' && o.kind === 'warehouse')),
    );
  }
  function ageing(d: Purchasing): Bucket[] {
    const a = d.currencies[0]?.ageing;
    if (!a) return [];
    const b = (id: string, label: string, v: string, tone: Bucket['tone'], hatched = false) => ({
      id,
      label,
      value: n(v),
      display: compact(v)?.short ?? '',
      exact: compact(v)?.exact,
      tone,
      hatched,
    });
    return [
      b('not_due', 'Not due yet', a.not_due, 1, true),
      b('d0_30', '1–30 days late', a.d0_30, 'warning'),
      b('d31_60', '31–60 days', a.d31_60, 6),
      b('d61_90', '61–90 days', a.d61_90, 'destructive'),
      b('d90', 'Over 90 days', a.d90_plus, 4),
    ];
  }
  const filterOptions = (d: Purchasing) => [
    { value: 'all', label: 'With activity', count: visible(d, 'all').length },
    { value: 'attention', label: 'Needs attention', count: visible(d, 'attention').length },
    { value: 'warehouses', label: 'Warehouses', count: visible(d, 'warehouses').length },
  ];
  const STATE_LABEL = {
    none: 'Not split yet',
    allocated: 'Split, not sent',
    partly_sent: 'Partly sent',
    sent: 'Sent',
  } as const;
</script>

<script lang="ts">
  const centralColumns: ColumnDef<CentralPo>[] = [
    {
      accessorKey: 'orderNumber',
      header: 'Order',
      meta: { primary: true, label: 'Order' },
      cell: ({ row }) => renderSnippet(poCell, row.original),
    },
    {
      id: 'progress',
      header: 'Sent to branches',
      enableSorting: false,
      cell: ({ row }) => renderSnippet(progressCell, row.original),
    },
    {
      accessorKey: 'expectedDate',
      header: 'Expected',
      meta: { numeric: true, label: 'Expected' },
      cell: ({ row }) => day(row.original.expectedDate),
    },
    {
      accessorKey: 'state',
      header: 'State',
      cell: ({ row }) => renderSnippet(stateCell, row.original),
    },
  ];
</script>

{#snippet poCell(po: CentralPo)}
  <Cell strong value={po.orderNumber} sub={po.supplierName} />
{/snippet}

{#snippet progressCell(po: CentralPo)}
  {@const ordered = Number(po.ordered)}
  {@const sent = Number(po.dispatched)}
  {@const received = Number(po.received)}
  <div class="flex max-w-80 min-w-56 flex-col gap-1.5">
    <div aria-hidden="true" class="flex h-2 overflow-hidden rounded-full bg-muted">
      <span class="h-full bg-chart-1" style:width={`${(sent / ordered) * 100}%`}></span>
      <span
        class="h-full hatch text-chart-1"
        style:width={`${((received - sent) / ordered) * 100}%`}
      ></span>
    </div>
    <span class="text-xs text-muted-foreground tabular-nums">
      <span class="font-medium text-foreground">{countText(sent)}</span> of {countText(ordered)} pcs sent
      to {po.branches}
      branches{received > sent ? ` · ${countText(received - sent)} still at the DC` : ''}
    </span>
  </div>
{/snippet}

{#snippet stateCell(po: CentralPo)}
  <StatusBadge
    tone={po.state === 'partly_sent' ? 'info' : 'neutral'}
    label={STATE_LABEL[po.state]}
  />
{/snippet}

{#snippet header(d: Purchasing, loading: boolean, empty = false)}
  <PageHeader
    title="Purchasing"
    description="What each outlet has on order, has received but not been billed for, and owes its suppliers."
  >
    {#snippet meta()}
      {#if loading}
        <Skeleton class="h-4 w-52" />
      {:else}
        <span>{d.outlets.length + d.notCovered.length} outlets</span>
        <span aria-hidden="true">·</span>
        <span>Updated {time(d.asOf)}</span>
      {/if}
    {/snippet}
    {#snippet actions()}
      {#if !empty && !loading}
        <Button variant="outline"><Icon name="export" size={16} />Export</Button>
      {/if}
    {/snippet}
  </PageHeader>
{/snippet}

{#snippet summary(d: Purchasing)}
  {@const c = d.currencies[0]}
  {@const k = d.breakdown}
  {@const late = d.outlets.filter((o) => o.suppliersOverdue > 0).length}
  {@const lateSuppliers = d.outlets.reduce((s, o) => s + o.suppliersOverdue, 0)}
  {@const openPos = d.outlets.reduce((s, o) => s + o.openPos, 0)}
  {@const latePos = d.outlets.reduce((s, o) => s + o.overduePos, 0)}
  {@const receipts = d.outlets.reduce((s, o) => s + o.receiptsToBill, 0)}
  {@const approvals = d.outlets.reduce((s, o) => s + o.awaitingApproval, 0)}
  {@const oldest =
    d.outlets
      .map((o) => o.oldestReceiptToBill)
      .filter(Boolean)
      .sort()[0] ?? null}
  {@const oldDays = daysSince(d.asOf, oldest)}
  {@const oldText = `oldest ${day(oldest)}${oldDays > 30 ? `, ${oldDays} days` : ''}`}
  {#if d.money && c}
    <KpiGrid label="Purchasing summary">
      {#snippet lead()}
        <Kpi
          emphasis="lead"
          label="Owed to suppliers"
          value={compact(c.balance)?.short ?? null}
          exact={compact(c.balance)?.exact}
          sub={n(c.overdue) > 0
            ? `${compact(c.overdue)?.short} past due · ${lateSuppliers} suppliers at ${late} outlets`
            : 'Nothing past due'}
          subTone={n(c.overdue) > 0 ? 'warning' : 'default'}
        >
          <BucketBar
            label="What is owed, by days past due"
            buckets={ageing(d)}
            total={n(c.balance)}
          />
        </Kpi>
      {/snippet}
      <Kpi
        label="Received, not billed yet"
        value={compact(c.receiptsToBillValue)?.short ?? null}
        exact={compact(c.receiptsToBillValue)?.exact}
        sub={`${receipts} receipts · ${oldText}`}
        subTone={oldDays > 30 ? 'warning' : 'default'}
        action={receipts ? { href: '#bills', label: 'Bill receipts' } : null}
      >
        <MiniBar
          label="Receipts not billed, by age"
          segments={[
            part('week', 'This week', k.receiptsByAge.thisWeek, 1, true),
            part('month', '1–4 weeks', k.receiptsByAge.weeks1to4, 1),
            part('older', 'Older', k.receiptsByAge.older, 'warning'),
          ]}
        />
      </Kpi>
      <Kpi
        label="On order"
        value={compact(c.openPoValue)?.short ?? null}
        exact={compact(c.openPoValue)?.exact}
        sub={`${openPos} purchase orders${latePos ? ` · ${latePos} late` : ''}`}
        subTone={latePos ? 'warning' : 'default'}
        action={{ href: '#pos', label: 'Open purchase orders' }}
      >
        <MiniBar
          label="Purchase orders by state"
          segments={[
            part('sent', 'Sent', k.posByState.sent, 1, true),
            part('partly', 'Partly received', k.posByState.partlyReceived, 1),
            part('late', 'Late', k.posByState.late, 'warning'),
          ]}
        />
      </Kpi>
      {#if n(c.advances) > 0}
        <Kpi
          label="Advances paid"
          value={compact(c.advances)?.short ?? null}
          exact={compact(c.advances)?.exact}
          sub={n(k.advancesOver30Days) > 0
            ? `${compact(k.advancesOver30Days)?.short} unused for over 30 days`
            : 'Not set against a bill yet'}
          subTone={n(k.advancesOver30Days) > 0 ? 'warning' : 'default'}
          action={{ href: '#advances', label: 'Set against bills' }}
        >
          <MiniBar
            label="Advances by age"
            segments={advanceParts(c.advances, k.advancesOver30Days)}
          />
        </Kpi>
      {/if}
      {#if approvals}
        <Kpi
          label="Waiting for your approval"
          value={countText(approvals)}
          tone="warning"
          sub="1 purchase order at Trendz DC Bhiwandi"
          action={{ href: '#approve', label: 'Review' }}
        />
      {:else}
        <Kpi label="Waiting for your approval" value="0" quietLine="Nothing to approve" />
      {/if}
    </KpiGrid>
  {:else}
    <!-- Counts only: the role sees no money. Same grid, no empty money slots. -->
    <KpiGrid label="Purchasing summary">
      {#snippet lead()}
        <Kpi
          emphasis="lead"
          label="Purchase orders open"
          value={countText(openPos)}
          sub={latePos ? `${latePos} past their expected date` : 'None late'}
          subTone={latePos ? 'warning' : 'default'}
        >
          <MiniBar
            label="Purchase orders by state"
            segments={[
              count('sent', 'Sent', k.posByState.sent, 1, true),
              count('partly', 'Partly received', k.posByState.partlyReceived, 1),
              count('late', 'Late', k.posByState.late, 'warning'),
            ]}
          />
        </Kpi>
      {/snippet}
      <Kpi
        label="Receipts to bill"
        value={countText(receipts)}
        sub={oldText}
        subTone={oldDays > 30 ? 'warning' : 'default'}
      >
        <MiniBar
          label="Receipts not billed, by age"
          segments={[
            count('week', 'This week', k.receiptsByAge.thisWeek, 1, true),
            count('month', '1–4 weeks', k.receiptsByAge.weeks1to4, 1),
            count('older', 'Older', k.receiptsByAge.older, 'warning'),
          ]}
        />
      </Kpi>
      <Kpi
        label="Suppliers past due"
        value={countText(lateSuppliers)}
        sub={`At ${late} outlets · amounts are with the brand owner`}
        tone="warning"
      />
      {#if approvals}
        <Kpi
          label="Waiting for an owner"
          value={countText(approvals)}
          sub="An owner approves purchase orders"
          tone="warning"
        />
      {:else}
        <Kpi label="Waiting for an owner" value="0" quietLine="Nothing waiting" />
      {/if}
    </KpiGrid>
  {/if}
{/snippet}

{#snippet outletTable(d: Purchasing, filter: Filter)}
  {@const rows = visible(d, filter)}
  {@const idle = d.outlets.filter(isQuiet)}
  <Section
    id="outlets"
    title="By outlet"
    description={d.money
      ? 'Amounts are each outlet’s own Payables total. Voided payments don’t count.'
      : undefined}
  >
    {#snippet actions()}
      <SegmentedControl aria-label="Show outlets" value={filter} options={filterOptions(d)} />
    {/snippet}
    {#if rows.length === 0}
      <PageEmpty
        kind="filtered"
        title={filter === 'attention'
          ? 'No outlet needs attention'
          : 'No warehouse has purchasing open'}
        description="Nothing is late, past due or waiting for approval."
        onClear={() => {}}
      />
    {:else}
      <OutletsTable {rows} money={d.money} />
    {/if}
    {#snippet footnote()}
      {#if idle.length && filter === 'all'}
        <p class="flex flex-wrap items-baseline gap-x-1.5">
          <span class="font-medium text-foreground">Nothing open at {idle.length} outlets:</span>
          {idle.map((o) => o.name.replace('Trendz ', '')).join(', ')}.
        </p>
      {/if}
      {#if d.notCovered.length}
        <p class="mt-1">
          {d.notCovered.map((o) => o.name).join(' and ')} aren’t included: their plan doesn’t share buying
          with HQ.
          <a href="#plans" class="font-medium text-primary underline-offset-4 hover:underline"
            >Compare plans</a
          >
        </p>
      {/if}
    {/snippet}
  </Section>
{/snippet}

{#snippet centralOrders(d: Purchasing)}
  <Section
    id="central"
    title="Split orders from the warehouse"
    count={d.centralPos.length}
    description="Orders Trendz DC Bhiwandi placed for the branches, and how much has been sent on."
  >
    {#if d.centralPos.length === 0}
      <PageEmpty
        kind="filtered"
        icon="transfer"
        title="No warehouse order is split among branches yet"
        description="When the DC orders for several branches, each one’s share and what has left the warehouse show here."
      />
    {:else}
      <RefTable
        label="Split orders"
        rows={d.centralPos}
        getRowId={(po) => po.purchaseOrderId}
        columns={centralColumns}
        stickyFirstColumn
        rowHref={() => '#po'}
      />
    {/if}
  </Section>
{/snippet}

{#snippet loadingPage()}
  <div class="flex flex-col gap-10" aria-busy="true">
    {@render header(PURCHASING, true)}
    <KpiGrid label="Purchasing summary" cellMin="17rem">
      {#snippet lead()}
        <Kpi emphasis="lead" label="Owed to suppliers" value="" loading>
          <Skeleton class="h-3 w-full" />
        </Kpi>
      {/snippet}
      <Kpi label="Received, not billed yet" value="" loading />
      <Kpi label="On order" value="" loading />
      <Kpi label="Waiting for your approval" value="" loading />
      <Kpi label="Advances paid" value="" loading />
    </KpiGrid>
    <Section title="By outlet">
      <div class="flex flex-col divide-y border-y">
        {#each [0, 1, 2, 3] as i (i)}
          <div class="flex h-14 items-center gap-6">
            <div class="flex flex-1 flex-col gap-1.5">
              <Skeleton class="h-4 w-40" /><Skeleton class="h-3 w-24" />
            </div>
            {#each [0, 1, 2, 3] as j (j)}
              <div class="flex w-28 flex-col items-end gap-1.5">
                <Skeleton class="h-4 w-20" /><Skeleton class="h-3 w-14" />
              </div>
            {/each}
            <Skeleton class="size-9 rounded-lg" />
          </div>
        {/each}
      </div>
    </Section>
  </div>
{/snippet}

{#snippet page(view: View)}
  <RefShell business={HQ_BUSINESS} nav={HQ_NAV} navLabel="Brand HQ" user={OWNER}>
    {#if view.status === 'loading'}
      {@render loadingPage()}
    {:else}
      <div class="flex flex-col gap-10">
        {@render header(view.data, false, firstRun(view.data))}
        {#if view.status === 'error'}
          <ErrorState
            title="Couldn’t load purchasing"
            message="The server didn’t answer. Your outlets’ orders and bills are safe; try again in a moment."
            onRetry={() => {}}
          />
        {:else if firstRun(view.data)}
          <PageEmpty
            kind="first-run"
            icon="receipts"
            title="No purchasing at any outlet yet"
            description="When an outlet or the warehouse raises a purchase order, receives goods or records a supplier bill, what’s on order and what’s owed shows here, outlet by outlet."
          >
            {#snippet actions()}
              <Button><Icon name="plus" size={16} />New purchase order at the DC</Button>
              <Button variant="ghost">Add suppliers first</Button>
            {/snippet}
            {#snippet preview()}
              <div class="flex flex-col gap-4 rounded-2xl border border-dashed p-6">
                <span class="block h-10 w-40 rounded-md hatch text-border"></span>
                <div class="flex h-3 gap-[3px]">
                  <span class="block h-full flex-[5] rounded-[3px] hatch text-border"></span>
                  <span class="block h-full flex-[2] rounded-[3px] bg-border"></span>
                  <span class="block h-full flex-1 rounded-[3px] bg-border/70"></span>
                </div>
                {#each [0, 1, 2] as i (i)}
                  <div class="flex items-center justify-between border-t border-dashed pt-3">
                    <span class="block h-3 w-28 rounded bg-border/70"></span>
                    <span class="block h-3 w-16 rounded bg-border/70"></span>
                  </div>
                {/each}
              </div>
            {/snippet}
          </PageEmpty>
        {:else}
          {@render summary(view.data)}
          {#if !view.data.money}
            <PageEmpty
              kind="restricted"
              title="Amounts are shown to brand owners and accountants"
              description="You see what’s open and late at each outlet; ask the brand owner if you need the money."
            />
          {/if}
          {@render outletTable(view.data, view.filter ?? 'all')}
          {@render centralOrders(view.data)}
        {/if}
      </div>
    {/if}
  </RefShell>
{/snippet}

<Story name="Loaded (HQ, 9 outlets)">
  {#snippet template()}{@render page({ data: PURCHASING })}{/snippet}
</Story>

<Story name="First run">
  {#snippet template()}{@render page({ data: PURCHASING_FIRST_RUN })}{/snippet}
</Story>

<Story name="Filtered empty">
  {#snippet template()}{@render page({ data: PURCHASING_CALM, filter: 'attention' })}{/snippet}
</Story>

<Story name="Loading">
  {#snippet template()}{@render page({ data: PURCHASING, status: 'loading' })}{/snippet}
</Story>

<Story name="Error">
  {#snippet template()}{@render page({ data: PURCHASING, status: 'error' })}{/snippet}
</Story>

<Story name="Area manager (no money)">
  {#snippet template()}{@render page({ data: PURCHASING_COUNTS })}{/snippet}
</Story>

<Story name="Plan covers 7 of 9 outlets">
  {#snippet template()}{@render page({ data: PURCHASING_PARTLY_COVERED })}{/snippet}
</Story>

<Story name="Calm (nothing past due, nothing to approve)">
  {#snippet template()}{@render page({ data: PURCHASING_CALM })}{/snippet}
</Story>
