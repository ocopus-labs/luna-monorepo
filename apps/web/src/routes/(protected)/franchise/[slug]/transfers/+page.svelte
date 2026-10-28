<script lang="ts">
  import {
    HQ_TRANSFER_PAGE,
    HQ_TRANSFER_STATES,
    HQ_TRANSFER_WINDOWS,
    fetchHqTransfers,
    formatDate,
    hqKeys,
    hqTransferDaysFrom,
    hqTransferStateFrom,
    isBrandOwner,
    toSectionState,
    type HqTransferCurrency,
    type HqTransferRow,
    type HqTransfers,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    BucketBar,
    Button,
    Cell,
    DataTable,
    Field,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    TableSkeleton,
    countColumn,
    countText,
    createDataTable,
    moneyText,
    namesText,
    renderSnippet,
    textColumn,
    type Bucket,
    type ColumnDef,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import {
    outletHref,
    transferStateLabel,
    transferStatusLabel,
    transitAgeLabel,
  } from '$lib/hq/oversight';
  import { PLANS_HREF, hqMeta, notIncludedText, shortOutletName } from '$lib/hq/page';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Transfers (RX-43 `hq/transfers`; UI-4a Report): stock moving
   * between the brand's outlets in the caller's scope. The summary leads
   * with what is on the road (valued at the sender's cost, per currency,
   * with how long as one bar), then what hasn't been sent, what arrived and
   * what arrived short or damaged in the window. Per outlet (outlets with
   * nothing moving fold into the footnote), then the list for one state.
   * The state, window and page are in the URL. A row opens at the outlet
   * only where the caller manages it (server-decided `openAt`).
   */
  type TransferOutlet = HqTransfers['outlets'][number];

  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const client = browserStaffClient();
  const env = publicEnv();

  const state = $derived(hqTransferStateFrom(page.url.searchParams.get('state')));
  const days = $derived(hqTransferDaysFrom(page.url.searchParams.get('days')));
  /** The API pages up to offset 10,000. */
  const MAX_PAGE = Math.floor(10_000 / HQ_TRANSFER_PAGE);
  const offset = $derived(
    Math.min(MAX_PAGE, Math.max(0, Math.floor(Number(page.url.searchParams.get('page')) || 0))) *
      HQ_TRANSFER_PAGE,
  );

  const query = createQuery(() => ({
    queryKey: hqKeys.transfers(brand?.id ?? '', { state, days, offset }),
    queryFn: () => fetchHqTransfers(client, brand!.id, { state, days, offset }),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(query, {
      isEmpty: (d) => d.outlets.length === 0 && d.notCovered.length === 0,
    }),
  );
  const metaParts = $derived(hqMeta(coverage, query.data?.asOf));

  function setParams(set: Record<string, string | null>) {
    const next = new URL(page.url);
    for (const [k, v] of Object.entries(set)) {
      if (v === null || v === '') next.searchParams.delete(k);
      else next.searchParams.set(k, v);
    }
    void goto(next, { replaceState: true, keepFocus: true, noScroll: true });
  }
  const stateHref = (s: string) => {
    const next = new URL(page.url);
    next.searchParams.delete('page');
    if (s === 'open') next.searchParams.delete('state');
    else next.searchParams.set('state', s);
    return `${next.pathname}${next.search}#transfers`;
  };

  const stateOptions = $derived(
    HQ_TRANSFER_STATES.map((s) => ({ value: s, label: transferStateLabel(s) })),
  );
  const windowOptions = $derived(
    HQ_TRANSFER_WINDOWS.map((d) => ({
      value: String(d),
      label: m.hq_tr_window({ days: String(d) }),
    })),
  );

  const n = (v: string | number | null | undefined) => Number(v ?? 0);
  const short = (v: string | number | null | undefined, currency: string) =>
    moneyText(v ?? 0, currency)?.short ?? '';
  const shortOf = (o: { shortValue: string | null; damagedValue: string | null }) =>
    n(o.shortValue) + n(o.damagedValue);
  const shortName = (name: string) => (brand ? shortOutletName(name, brand.name) : name);
  const oldestDays = (d: HqTransfers) =>
    Math.max(0, ...d.outlets.map((o) => o.oldestInTransitDays ?? 0));

  const AGE_TONE: Record<string, Bucket['tone']> = {
    d0_2: 1,
    d3_7: 1,
    d8_14: 'warning',
    d15_plus: 'destructive',
  };
  /** How long transfers have been on the road: values for a currency, or counts. */
  function ageBuckets(d: HqTransfers, c: HqTransferCurrency | null): Bucket[] {
    return d.summary.ageing.map((a) => {
      const v = c ? c.ageing.find((x) => x.bucket === a.bucket)?.value ?? '0' : a.count;
      const t = c ? moneyText(v, c.currency) : null;
      return {
        id: a.bucket,
        label: transitAgeLabel(a.bucket),
        value: n(v),
        display: t ? t.short : countText(a.count),
        exact: t?.exact,
        tone: AGE_TONE[a.bucket] ?? 1,
        hatched: a.bucket === 'd0_2',
      };
    });
  }
  function roadSub(d: HqTransfers): string {
    return d.summary.inTransit
      ? m.hq_tr_road_sub({
          count: d.summary.inTransit,
          days: m.hq_tr_days_long({ count: oldestDays(d) }),
        })
      : m.hq_tr_road_none();
  }

  // ── By outlet ─────────────────────────────────────────────────────────
  const quietOutlet = (o: TransferOutlet) =>
    o.requested + o.awaitingDispatch + o.inTransitIn + o.inTransitOut + o.received === 0;
  const outletRows = $derived((query.data?.outlets ?? []).filter((o) => !quietOutlet(o)));
  const money = $derived(query.data?.money ?? false);
  const valueSub = (count: number, v: string | null, currency: string) =>
    money && count > 0 && v !== null ? short(v, currency) : null;

  const outletColumns: ColumnDef<TransferOutlet>[] = [
    textColumn<TransferOutlet>({
      id: 'name',
      header: m.hq_col_outlet(),
      value: (o) => o.name,
      sub: (o) => (o.kind === 'warehouse' ? m.hq_kind_warehouse() : null),
      primary: true,
    }),
    countColumn<TransferOutlet>({
      id: 'waiting',
      header: m.hq_tr_col_waiting(),
      count: (o) => o.requested + o.awaitingDispatch,
    }),
    countColumn<TransferOutlet>({
      id: 'coming',
      header: m.hq_tr_col_coming(),
      count: (o) => o.inTransitIn,
      sub: (o) => valueSub(o.inTransitIn, o.inTransitInValue, o.currency),
    }),
    countColumn<TransferOutlet>({
      id: 'going',
      header: m.hq_tr_col_going(),
      count: (o) => o.inTransitOut,
      sub: (o) => valueSub(o.inTransitOut, o.inTransitOutValue, o.currency),
    }),
    {
      id: 'oldest',
      accessorFn: (o) => o.oldestInTransitDays ?? -1,
      header: m.hq_tr_col_oldest(),
      meta: { numeric: true, label: m.hq_tr_col_oldest() },
      cell: ({ row }) => renderSnippet(oldestCell, row.original),
    },
    countColumn<TransferOutlet>({
      id: 'received',
      header: m.hq_tr_col_received(),
      count: (o) => o.received,
      sub: (o) => (o.discrepancies ? m.hq_tr_cell_short({ count: o.discrepancies }) : null),
      tone: (o) => (o.discrepancies ? 'warning' : 'default'),
    }),
  ];
  const outletModel = createDataTable<TransferOutlet>({
    get data() {
      return outletRows;
    },
    columns: outletColumns,
    getRowId: (o) => o.businessId,
    features: { sorting: true },
  });

  // ── The list for one state ────────────────────────────────────────────
  const transferColumns: ColumnDef<HqTransferRow>[] = [
    {
      id: 'transfer',
      accessorFn: (t) => t.documentNumber ?? '',
      header: m.hq_tr_col_transfer(),
      meta: { primary: true, label: m.hq_tr_col_transfer() },
      cell: ({ row }) => renderSnippet(transferCell, row.original),
    },
    {
      id: 'route',
      accessorFn: (t) => `${t.from.name} ${t.to.name}`,
      header: m.hq_tr_col_route(),
      meta: { label: m.hq_tr_col_route() },
      cell: ({ row }) => renderSnippet(routeCell, row.original),
    },
    {
      id: 'age',
      accessorFn: (t) => t.daysInTransit ?? -1,
      header: m.hq_tr_col_age(),
      meta: { numeric: true, label: m.hq_tr_col_age() },
      cell: ({ row }) => renderSnippet(ageCell, row.original),
    },
    {
      id: 'value',
      accessorFn: (t) => n(t.valueInTransit ?? t.valueSent),
      header: m.hq_tr_col_value(),
      meta: { numeric: true, label: m.hq_tr_col_value() },
      cell: ({ row }) => renderSnippet(valueCell, row.original),
    },
  ];
  const listRows = $derived(query.data?.transfers ?? []);
  const transferModel = createDataTable<HqTransferRow>({
    get data() {
      return listRows;
    },
    columns: transferColumns,
    getRowId: (t) => t.id,
    features: { sorting: true },
    state: {
      get columnVisibility() {
        return { value: money };
      },
    },
  });
  const listLinked = $derived(listRows.length > 0 && listRows.every((t) => !!t.openAt));
</script>

{#snippet oldestCell(o: TransferOutlet)}
  <Cell
    numeric
    value={o.oldestInTransitDays === null ? '—' : m.hq_tr_days_long({ count: o.oldestInTransitDays })}
    quiet={o.oldestInTransitDays === null}
    tone={(o.oldestInTransitDays ?? 0) >= 8 ? 'warning' : 'default'}
  />
{/snippet}

{#snippet transferCell(t: HqTransferRow)}
  <Cell
    strong
    value={t.documentNumber ?? m.hq_tr_no_doc()}
    sub={[transferStatusLabel(t.status), t.discrepancy ? m.hq_tr_short_badge() : null]
      .filter(Boolean)
      .join(' · ')}
  />
{/snippet}

{#snippet routeCell(t: HqTransferRow)}
  <Cell
    value={m.hq_tr_route({ from: shortName(t.from.name), to: shortName(t.to.name) })}
    sub={formatDate(t.closedAt ?? t.dispatchedAt ?? t.createdAt)}
  />
{/snippet}

{#snippet ageCell(t: HqTransferRow)}
  <Cell
    numeric
    value={t.daysInTransit === null ? '—' : m.hq_tr_days_long({ count: t.daysInTransit })}
    quiet={t.daysInTransit === null}
    tone={t.ageing === 'd15_plus' ? 'warning' : 'default'}
  />
{/snippet}

{#snippet valueCell(t: HqTransferRow)}
  <Cell
    amount={t.valueInTransit ?? t.valueSent}
    currency={t.currency}
    sub={t.discrepancy ? short(shortOf({ shortValue: t.valueShort, damagedValue: t.valueDamaged }), t.currency) : null}
    tone={t.discrepancy ? 'warning' : 'default'}
  />
{/snippet}

{#snippet receivedTile(d: HqTransfers, c: HqTransferCurrency | null)}
  {@const lost = c ? shortOf(c) : 0}
  {#if d.summary.received}
    <Kpi
      label={m.hq_tr_stat_received({ days: String(d.days) })}
      value={countText(d.summary.received)}
      sub={c ? m.hq_tr_received_sub({ amount: short(c.receivedValue, c.currency) }) : null}
    >
      {#if c}
        <MiniBar
          label={m.hq_tr_received_by()}
          segments={[
            {
              id: 'ok',
              label: m.hq_tr_as_sent(),
              value: Math.max(0, n(c.receivedValue) - lost),
              display: short(Math.max(0, n(c.receivedValue) - lost), c.currency),
              tone: 1,
            },
            {
              id: 'short',
              label: m.hq_tr_stat_discrepancies(),
              value: lost,
              display: short(lost, c.currency),
              tone: 'warning',
            },
          ]}
        />
      {/if}
    </Kpi>
  {:else}
    <Kpi
      label={m.hq_tr_stat_received({ days: String(d.days) })}
      value="0"
      quietLine={m.hq_tr_received_none()}
    />
  {/if}
{/snippet}

{#snippet summary(d: HqTransfers, c: HqTransferCurrency | null)}
  <KpiGrid
    label={c && d.currencies.length > 1
      ? m.hq_tr_currency_summary({ currency: c.currency })
      : m.hq_tr_summary()}
  >
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label={m.hq_tr_stat_in_transit()}
        {...c ? { amount: c.inTransitValue, currency: c.currency } : { value: countText(d.summary.inTransit) }}
        sub={roadSub(d)}
        subTone={oldestDays(d) >= 8 ? 'warning' : 'default'}
        action={d.summary.inTransit
          ? { href: stateHref('in_transit'), label: m.hq_tr_show() }
          : null}
      >
        {#if d.summary.inTransit}
          <BucketBar
            label={m.hq_tr_ageing_title()}
            buckets={ageBuckets(d, c)}
            total={c ? n(c.inTransitValue) : d.summary.inTransit}
          />
        {/if}
      </Kpi>
    {/snippet}
    {#if d.summary.requested}
      <Kpi
        label={m.hq_tr_waiting()}
        value={countText(d.summary.requested)}
        sub={m.hq_tr_waiting_sub()}
        tone="warning"
        action={{ href: stateHref('requested'), label: m.hq_tr_show() }}
      />
    {:else}
      <Kpi label={m.hq_tr_waiting()} value="0" quietLine={m.hq_tr_waiting_none()} />
    {/if}
    {@render receivedTile(d, c)}
    {#if d.summary.discrepancies}
      <Kpi
        label={m.hq_tr_stat_discrepancies()}
        value={countText(d.summary.discrepancies)}
        tone="warning"
        sub={c ? m.hq_tr_received_sub({ amount: short(shortOf(c), c.currency) }) : null}
        action={{ href: stateHref('discrepancy'), label: m.hq_tr_show() }}
      />
    {:else}
      <Kpi label={m.hq_tr_stat_discrepancies()} value="0" quietLine={m.hq_tr_short_none()} />
    {/if}
  </KpiGrid>
{/snippet}

{#snippet listSection(d: HqTransfers)}
  {@const pageNo = Math.floor(offset / HQ_TRANSFER_PAGE)}
  <Section
    id="transfers"
    title={transferStateLabel(d.state)}
    count={d.total}
    description={money ? m.hq_tr_list_description() : undefined}
  >
    {#snippet actions()}
      <Field.Root orientation="horizontal" class="items-center gap-3">
        <Field.Label class="whitespace-nowrap">{m.hq_tr_state_label()}</Field.Label>
        <div class="w-48">
          <Select
            value={state}
            options={stateOptions}
            onValueChange={(v) => setParams({ state: v === 'open' ? null : v, page: null })}
          />
        </div>
      </Field.Root>
    {/snippet}
    {#if d.transfers.length === 0}
      <PageEmpty
        kind="filtered"
        icon="transfer"
        title={m.hq_tr_empty()}
        description={m.hq_tr_empty_body()}
        onClear={d.state === 'open' ? undefined : () => setParams({ state: null, page: null })}
      />
    {:else}
      <DataTable
        model={transferModel}
        label={m.hq_tr_list_table()}
        stickyFirstColumn
        rowHref={listLinked
          ? (t) => outletHref(t.openAt, `/inventory/transfers/${t.id}`) ?? ''
          : undefined}
        rowLabel={(t) => m.hq_tr_open_named({ from: t.from.name, to: t.to.name })}
      />
      {#if d.total > HQ_TRANSFER_PAGE}
        <div class="flex flex-wrap items-center justify-end gap-3">
          <span class="text-sm text-muted-foreground tabular-nums" role="status" aria-live="polite"
            >{m.hq_tr_page_of({
              from: String(offset + 1),
              to: String(offset + d.transfers.length),
              total: String(d.total),
            })}</span
          >
          <Button
            variant="outline"
            disabled={pageNo === 0}
            onclick={() => setParams({ page: pageNo <= 1 ? null : String(pageNo - 1) })}
            >{m.hq_tr_page_prev()}</Button
          >
          <Button
            variant="outline"
            disabled={offset + d.transfers.length >= d.total}
            onclick={() => setParams({ page: String(pageNo + 1) })}>{m.hq_tr_page_next()}</Button
          >
        </div>
      {/if}
    {/if}
  </Section>
{/snippet}

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_transfers(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_transfers()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-10">
    <PageHeader title={m.hq_tr_title()} description={m.hq_tr_lead()}>
      {#snippet meta()}
        <span class="flex flex-wrap items-center gap-x-1.5" data-testid="hq-meta">
          {#each metaParts as part, i (i)}
            {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
          {/each}
        </span>
      {/snippet}
      {#snippet actions()}
        <Field.Root orientation="horizontal" class="items-center gap-3">
          <Field.Label class="whitespace-nowrap">{m.hq_tr_window_label()}</Field.Label>
          <div class="w-44">
            <Select
              value={String(days)}
              options={windowOptions}
              onValueChange={(v) => setParams({ days: v === '30' ? null : v, page: null })}
            />
          </div>
        </Field.Root>
      {/snippet}
    </PageHeader>

    <SectionView
      state={section}
      noun={m.hq_tr_noun()}
      onRetry={() => query.refetch()}
      retrying={query.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.hq_tr_summary()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.hq_tr_stat_in_transit()} value="" loading />
            {/snippet}
            <Kpi label={m.hq_tr_waiting()} value="" loading />
            <Kpi label={m.hq_tr_col_received()} value="" loading />
            <Kpi label={m.hq_tr_stat_discrepancies()} value="" loading />
          </KpiGrid>
          <Section title={m.hq_by_outlet()} loading>
            <TableSkeleton
              columns={[
                { label: m.hq_col_outlet() },
                { label: m.hq_tr_col_waiting(), numeric: true },
                { label: m.hq_tr_col_coming(), numeric: true },
                { label: m.hq_tr_col_going(), numeric: true },
                { label: m.hq_tr_col_oldest(), numeric: true },
                { label: m.hq_tr_col_received(), numeric: true },
              ]}
              rows={4}
            />
          </Section>
        </div>
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          level={2}
          icon="store"
          title={m.hq_no_outlets_yet()}
          description={owner ? m.hq_no_outlets_owner() : m.hq_no_outlets_member()}
        />
      {/snippet}
      {#snippet data(d)}
        <div class="flex flex-col gap-10" data-testid="hq-transfers">
          {#if d.outlets.length === 0}
            <PageEmpty
              kind="locked"
              level={2}
              title={m.hq_none_covered_title()}
              description={notIncludedText(d.notCovered) ?? undefined}
              action={owner ? { label: m.hq_compare_plans(), href: PLANS_HREF } : null}
            />
          {:else if outletRows.length === 0 && d.total === 0 && d.state === 'open'}
            <PageEmpty
              kind="first-run"
              level={2}
              icon="transfer"
              title={m.hq_tr_first_title()}
              description={m.hq_tr_first_body()}
            />
          {:else}
            {#if d.money && d.currencies.length}
              {#each d.currencies as c (c.currency)}
                {@render summary(d, c)}
              {/each}
            {:else}
              {@render summary(d, null)}
            {/if}

            <Section title={m.hq_by_outlet()} count={outletRows.length}>
              <DataTable model={outletModel} label={m.hq_tr_outlets_table()} stickyFirstColumn />
              {#snippet footnote()}
                {@const idle = d.outlets.filter(quietOutlet)}
                {#if idle.length}
                  <p data-testid="hq-transfers-folded">
                    {m.hq_tr_nothing_moving({
                      count: idle.length,
                      names: namesText(
                        idle.map((o) => shortName(o.name)),
                        8,
                      ),
                    })}
                  </p>
                {/if}
                {#if d.notCovered.length}
                  <p class="mt-1" data-testid="hq-not-covered">
                    {notIncludedText(d.notCovered)}
                    {#if owner}
                      <a
                        href={PLANS_HREF}
                        class="font-medium text-primary underline-offset-4 hover:underline"
                        >{m.hq_compare_plans()}</a
                      >
                    {/if}
                  </p>
                {/if}
              {/snippet}
            </Section>

            {@render listSection(d)}
          {/if}
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}
