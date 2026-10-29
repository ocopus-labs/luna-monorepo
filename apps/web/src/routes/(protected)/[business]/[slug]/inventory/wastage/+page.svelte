<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    PERIOD_PRESETS,
    chartNumber,
    countKeys,
    dateKey,
    fetchWastage,
    formatTime,
    shortDay,
    formatQuantity,
    periodFromParams,
    periodLabel,
    presetPeriod,
    stepPeriod,
    toSectionState,
    type WastageRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    Cell,
    DataTable,
    Icon,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Section,
    countText,
    createDataTable,
    moneyColumn,
    moneyText,
    renderSnippet,
    searchParamsToTableState,
    tableStateToSearchParams,
    textColumn,
    type ColumnDef,
    type MiniSegment,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { reasonLabel } from '$lib/inventory/format';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import WasteQuickDialog from '$lib/inventory/WasteQuickDialog.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Write-offs / wastage (inventory-brief §5.6; UI-4b List): what was
   * written off and why, this week by default. With nothing in the period
   * the page is one empty state (no ₹0 figure above it); otherwise one
   * summary figure (₹ for cost roles, entries for STAFF, D19) with the
   * reasons as its bar, then the log on the shared `DataTable`. A shop says
   * "write off damaged or lost pieces"; a restaurant keeps "log waste".
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const vertical = $derived(businessVertical());
  const params = $derived(page.url.searchParams);
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const period = $derived(
    params.get('from') ? periodFromParams(params, today) : presetPeriod('this_week', today),
  );
  const label = $derived(periodLabel(period, today));
  const PAGE_SIZE = 50;
  const URL_STATE = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const range = $derived({
    from: period.from,
    to: period.to,
    offset: view.pagination.pageIndex * PAGE_SIZE,
  });

  const report = createQuery(() => ({
    queryKey: countKeys.wastage(p?.businessId ?? '', range),
    queryFn: () => fetchWastage(client, p!.businessId, { ...range, limit: PAGE_SIZE }),
    enabled: !!p && !!access?.wastage && !!today,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchWastage>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const section = $derived(toSectionState(report, { isEmpty: (d) => d.total === 0 }));
  const r = $derived(report.data);
  const empty = $derived(report.isSuccess && report.data.total === 0);
  let logging = $state(false);

  function setPeriod(from: string, to: string) {
    const url = new URL(page.url);
    url.searchParams.set('from', from);
    url.searchParams.set('to', to);
    url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  const cur = $derived(p?.currency ?? 'INR');
  const seeCost = $derived(!!access?.seeCost);
  const TONES = [1, 2, 3, 4, 5, 6, 7, 8] as const;
  const reasons = $derived<MiniSegment[]>(
    (r?.byReason ?? []).map((g, i) => ({
      id: g.reasonCode,
      label: reasonLabel(g.reasonCode),
      value: seeCost ? chartNumber(g.value) : g.count,
      display:
        seeCost && g.value
          ? (moneyText(g.value, cur)?.short ?? String(g.count))
          : m.inv_entries({ count: g.count }),
      tone: TONES[i % TONES.length]!,
    })),
  );
  const clock = (iso: string) =>
    `${shortDay(dateKey(iso, { timeZone: p?.timezone }))}, ${formatTime(iso, { timeZone: p?.timezone })}`;

  const columns = $derived<ColumnDef<WastageRow>[]>([
    textColumn<WastageRow>({
      id: 'item',
      header: m.inv_item(),
      primary: true,
      value: (w) => w.name,
      sub: (w) => `${clock(w.performedAt)} · ${w.performedBy}`,
      def: { size: 260 },
    }),
    {
      id: 'qty',
      header: m.inv_qty_placeholder(),
      meta: { numeric: true, label: m.inv_qty_placeholder() },
      cell: ({ row }) => renderSnippet(qtyCell, row.original),
    },
    {
      id: 'reason',
      header: m.common_reason(),
      meta: { label: m.common_reason() },
      cell: ({ row }) => renderSnippet(reasonCell, row.original),
    },
    ...(seeCost
      ? [
          moneyColumn<WastageRow>({
            id: 'value',
            header: m.inv_value(),
            amount: (w) => w.value ?? null,
            currency: () => cur,
          }),
        ]
      : []),
  ]);

  const model = createDataTable<WastageRow>({
    get data() {
      return r?.rows ?? [];
    },
    get rowCount() {
      return r?.total ?? 0;
    },
    get columns() {
      return columns;
    },
    getRowId: (w) => w.id,
    mode: 'server',
    features: { pagination: { pageSizes: [PAGE_SIZE] } },
    state: {
      get pagination() {
        return view.pagination;
      },
    },
    onStateChange: (next) => {
      const search = tableStateToSearchParams(next, URL_STATE, page.url.searchParams);
      void goto(`?${search}`, { keepFocus: true, noScroll: true });
    },
  });
</script>

{#snippet qtyCell(w: WastageRow)}
  <Cell numeric value={formatQuantity(w.qtyBase, w.baseUnit, w.displayUnit)} />
{/snippet}

{#snippet reasonCell(w: WastageRow)}
  <span class="flex flex-col">
    <span class="text-foreground"
      >{w.reasonCode ? reasonLabel(w.reasonCode) : '—'}{#if w.orderId}
        · <a
          class="inline-flex min-h-10 items-center underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          href={`${p!.tenant}/orders/${w.orderId}`}
          >{m.inv_move_order({ number: w.orderNumber ?? '' })}</a
        >{/if}</span
    >
    {#if w.note}<span class="text-xs text-muted-foreground">{w.note}</span>{/if}
  </span>
{/snippet}

<svelte:head
  ><title
    >{m.inv_tab_wastage({ vertical })} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.wastage}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.inv_tab_wastage({ vertical })}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="wastage" />{/snippet}
    </PageHeader>
    <InventoryGate
      page={p}
      reason={access.reason}
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_waste_forbidden_title()}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader
      title={m.inv_tab_wastage({ vertical })}
      description={m.inv_ui_waste_lead({ vertical })}
    >
      {#snippet tabs()}<InventoryTabs page={p} {access} current="wastage" />{/snippet}
      {#snippet actions()}
        {#if access.move && !empty}
          <Button onclick={() => (logging = true)} class="max-sm:hidden"
            ><Icon name="trash" size={16} />{m.inv_ui_write_off_action({ vertical })}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    <PeriodStepper
      {label}
      from={period.from}
      to={period.to}
      max={today}
      presets={PERIOD_PRESETS}
      activePreset={period.preset === 'custom' ? null : period.preset}
      nextDisabled={!stepPeriod(period, 1, today)}
      onPrev={() => {
        const prev = stepPeriod(period, -1, today);
        if (prev) setPeriod(prev.from, prev.to);
      }}
      onNext={() => {
        const next = stepPeriod(period, 1, today);
        if (next) setPeriod(next.from, next.to);
      }}
      onPreset={(id) => {
        const pr = presetPeriod(id as (typeof PERIOD_PRESETS)[number]['id'], today);
        setPeriod(pr.from, pr.to);
      }}
      onCustom={(from, to) => setPeriod(from, to)}
      class="self-start"
    />

    {#if report.isError && !r}
      <Section
        title={m.inv_log()}
        error={{
          message: 'error' in section ? section.error.message : '',
          onRetry: () => report.refetch(),
          retrying: report.isFetching,
        }}
      >
        <span></span>
      </Section>
    {:else if empty}
      <PageEmpty
        kind="first-run"
        icon="inventory"
        title={m.inv_ui_waste_empty_title({
          vertical,
          period: label.charAt(0).toLowerCase() + label.slice(1),
        })}
        description={m.inv_ui_waste_empty_desc({ vertical })}
        action={access.move
          ? {
              label: m.inv_ui_write_off_action({ vertical }),
              icon: 'trash',
              onclick: () => (logging = true),
            }
          : null}
      />
    {:else}
      <KpiGrid label={m.inv_waste_strip({ label })} loading={report.isPending} stack>
        {#snippet lead()}
          {#if seeCost}
            <Kpi
              emphasis="lead"
              label={m.inv_ui_waste_total({ vertical })}
              amount={r?.totalValue ?? null}
              currency={cur}
              sub={r ? m.inv_entries({ count: r.total }) : null}
              loading={report.isPending}
            >
              {#if reasons.length > 0}<MiniBar label={m.inv_by_reason()} segments={reasons} />{/if}
            </Kpi>
          {:else}
            <Kpi
              emphasis="lead"
              label={m.inv_ui_waste_count({ vertical })}
              value={r ? countText(r.total) : null}
              loading={report.isPending}
            >
              {#if reasons.length > 0}<MiniBar label={m.inv_by_reason()} segments={reasons} />{/if}
            </Kpi>
          {/if}
        {/snippet}
      </KpiGrid>

      <Section title={m.inv_log()} count={r ? r.total : null}>
        <DataTable
          {model}
          label={m.inv_waste_caption()}
          status={report.isPending ? 'loading' : 'data'}
          stickyFirstColumn
          skeletonRows={6}
        />
      </Section>
    {/if}
  </div>

  {#if access.move}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="touch" onclick={() => (logging = true)}
        ><Icon name="trash" size={16} />{m.inv_ui_write_off_action({ vertical })}</Button
      >
    </div>
    <WasteQuickDialog
      bind:open={logging}
      businessId={p.businessId}
      currency={p.currency}
      {client}
      seeCost={access.seeCost}
    />
  {/if}
{/if}
