<script lang="ts">
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    ANALYTICS_PRESETS,
    analyticsKeys,
    analyticsPeriodFromParams,
    analyticsPresetPeriod,
    dateKey,
    fetchSalespersonSales,
    fetchSalesVariants,
    periodLabel,
    stepAnalyticsPeriod,
    toSectionState,
    type SalesVariantsData,
    type SalespersonSalesData,
    type SalespersonRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    DataTable,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Section,
    SegmentedControl,
    Select,
    cellMoneyText,
    countColumn,
    createDataTable,
    moneyColumn,
    moneyText,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { BarList } from '@ocopus/ui/charts';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * RX-33 Salespeople (Reports): sales and commission per salesperson, and
   * sales by variant (size/colour), for MANAGER+ and ACCOUNTANT. Every figure
   * is the server's, one currency at a time (a switch when the period holds
   * several); nothing is summed here. Ranges are business-zone keys in the
   * URL (`?from&to`, `?currency`, `?person`). STAFF get the forbidden state
   * and no request is made. UI-4c Report: net sales by salespeople as the
   * lead with each person's share as a ranked bar list (there are no sales
   * targets to measure against yet), commission and line discounts as tiles,
   * then the people and the variants on the shared `DataTable`.
   */
  let { data }: PageProps = $props();
  const ctx = $derived(data.outcome === 'ok' ? data.context : null);
  const business = $derived(ctx?.business ?? null);
  const access = $derived(data.salespeople);
  const client = browserStaffClient();

  const businessId = $derived(business?.id ?? '');
  const tz = $derived(business?.timezone ?? 'Asia/Kolkata');
  const base = $derived(business ? tenantBase(business.type, business.slug) : '');
  const on = $derived(browser && !!business && !!access?.figures);

  const params = $derived(page.url.searchParams);
  const today = $derived(business ? dateKey(Date.now(), { timeZone: tz }) : '');
  const period = $derived(analyticsPeriodFromParams(params, today, 'last_30_days'));
  const rangeLabel = $derived(today ? periodLabel(period, today) : '');
  /** `''` = everyone, `none` = lines with no salesperson, else a user id. */
  const person = $derived(params.get('person') ?? '');

  function setParams(next: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }
  function setPeriod(from: string, to: string) {
    const def = analyticsPresetPeriod('last_30_days', today);
    const same = from === def.from && to === def.to;
    setParams({ from: same ? null : from, to: same ? null : to });
  }

  const people = createQuery(() => ({
    queryKey: analyticsKeys.salespeople(businessId, period.from, period.to),
    queryFn: () => fetchSalespersonSales(client, businessId, period.from, period.to),
    enabled: on,
  }));
  const variants = createQuery(() => ({
    queryKey: analyticsKeys.salesVariants(businessId, period.from, period.to, person || null),
    queryFn: () =>
      fetchSalesVariants(client, businessId, period.from, period.to, {
        staffId: person || null,
        limit: 50,
      }),
    enabled: on,
  }));

  const currencies = $derived(people.data?.currencies.map((c) => c.currency) ?? []);
  const currency = $derived.by(() => {
    const want = params.get('currency');
    if (want && currencies.includes(want)) return want;
    return currencies[0] ?? business?.currency ?? 'INR';
  });
  const bucket = $derived(people.data?.currencies.find((c) => c.currency === currency) ?? null);
  const variantBucket = $derived(
    variants.data?.currencies.find((c) => c.currency === currency) ?? null,
  );
  const fm = (v: number) => cellMoneyText(v, currency)?.short ?? '';

  const peopleState = $derived(
    toSectionState<SalespersonSalesData>(people, { isEmpty: (d) => d.currencies.length === 0 }),
  );

  const nameOf = (r: SalespersonRow) => (r.staffId === null ? m.dash_sp_no_person() : r.name);
  const personOptions = $derived([
    { value: '', label: m.dash_sp_filter_everyone() },
    ...(bucket?.rows ?? [])
      .filter((r) => r.netValue !== 0 || r.quantity !== 0)
      .map((r) => ({ value: r.staffId ?? 'none', label: nameOf(r) })),
  ]);

  type VariantRow = SalesVariantsData['currencies'][number]['rows'][number];
  const reversedTotal = $derived(
    (bucket?.rows ?? []).reduce((a, r) => a + (r.commission.reversed ?? 0), 0),
  );
  const ranked = $derived(
    (bucket?.rows ?? [])
      .filter((r) => r.netValue > 0)
      .slice()
      .sort((a, b) => b.netValue - a.netValue)
      .slice(0, 8)
      .map((r, i) => ({
        id: r.staffId ?? 'none',
        label: nameOf(r),
        value: r.netValue,
        display: moneyText(r.netValue, currency)?.short ?? '',
        tone: (r.staffId === null ? 8 : i === 0 ? 1 : 2) as 1 | 2 | 8,
      })),
  );
  const peopleColumns: ColumnDef<SalespersonRow>[] = [
    textColumn<SalespersonRow>({
      id: 'person',
      header: m.dash_sp_col_person(),
      value: nameOf,
      primary: true,
      def: { size: 240 },
    }),
    countColumn<SalespersonRow>({
      id: 'units',
      header: m.dash_sp_col_units(),
      count: (r) => r.quantity,
    }),
    moneyColumn<SalespersonRow>({
      id: 'net',
      header: m.dash_sp_col_net(),
      amount: (r) => r.netValue,
      currency: () => currency,
      sub: (r) =>
        r.lineDiscounts > 0 ? m.dash_ui_sp_after_discounts({ amount: fm(r.lineDiscounts) }) : null,
    }),
    moneyColumn<SalespersonRow>({
      id: 'commission',
      header: m.dash_sp_col_commission(),
      amount: (r) => (r.commission.lines || r.commission.reversed ? r.commission.net : null),
      currency: () => currency,
      sub: (r) =>
        r.commission.reversed > 0
          ? m.dash_sp_commission_reversed({ amount: fm(r.commission.reversed) })
          : null,
    }),
  ];
  const peopleModel = createDataTable<SalespersonRow>({
    get data() {
      return bucket?.rows ?? [];
    },
    columns: peopleColumns,
    getRowId: (r) => r.staffId ?? 'none',
    features: { sorting: true },
    initialState: { sorting: [{ id: 'net', desc: true }] },
  });
  const variantColumns: ColumnDef<VariantRow>[] = [
    textColumn<VariantRow>({
      id: 'item',
      header: m.dash_sp_col_item(),
      value: (v) => v.itemName ?? m.dash_sp_unnamed_item(),
      sub: (v) =>
        [
          // The item name already carries the size and colour ("Gown · S / Wine").
          v.variantLabel && v.itemName?.includes(v.variantLabel)
            ? null
            : (v.variantLabel ?? m.dash_sp_no_variant()),
          v.sku,
        ]
          .filter(Boolean)
          .join(' · '),
      primary: true,
      def: { size: 320 },
    }),
    countColumn<VariantRow>({
      id: 'units',
      header: m.dash_sp_col_units(),
      count: (v) => v.quantity,
    }),
    moneyColumn<VariantRow>({
      id: 'net',
      header: m.dash_sp_col_net(),
      amount: (v) => v.netValue,
      currency: () => currency,
    }),
  ];
  const variantModel = createDataTable<VariantRow>({
    get data() {
      return variantBucket?.rows ?? [];
    },
    columns: variantColumns,
    getRowId: (v) => `${v.itemKey}|${v.variantId ?? ''}`,
    features: { sorting: true },
  });
</script>

<svelte:head><title>{m.dash_sp_title()}{business ? ` · ${business.name}` : ''}</title></svelte:head>

{#if business && access && !access.allowed}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.dash_sp_title()}
      back={{ href: `${base}/dashboard/reports`, label: m.dash_rep_title() }}
    />
    <PageEmpty
      kind="restricted"
      title={m.dash_sp_forbidden_title()}
      description={m.dash_sp_forbidden_body()}
    />
  </div>
{:else if business && access}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8" data-salespeople>
    <PageHeader
      title={m.dash_sp_title()}
      description={m.dash_sp_lead()}
      back={{
        href: `${base}/dashboard/reports?from=${period.from}&to=${period.to}`,
        label: m.dash_rep_title(),
      }}
    >
      {#snippet actions()}
        {#if currencies.length > 1}
          <SegmentedControl
            size="touch"
            aria-label={m.dash_sp_currency()}
            value={currency}
            options={currencies.map((c) => ({ value: c, label: c }))}
            onValueChange={(v) => setParams({ currency: v })}
          />
        {/if}
        <PeriodStepper
          label={rangeLabel}
          from={period.from}
          to={period.to}
          max={today}
          presets={ANALYTICS_PRESETS}
          activePreset={period.preset === 'custom' ? null : period.preset}
          nextDisabled={!stepAnalyticsPeriod(period, 1, today)}
          onPrev={() => {
            const p = stepAnalyticsPeriod(period, -1, today);
            if (p) setPeriod(p.from, p.to);
          }}
          onNext={() => {
            const p = stepAnalyticsPeriod(period, 1, today);
            if (p) setPeriod(p.from, p.to);
          }}
          onPreset={(id) => {
            const preset = ANALYTICS_PRESETS.find((p) => p.id === id);
            if (!preset) return;
            const p = analyticsPresetPeriod(preset.id, today);
            setPeriod(p.from, p.to);
          }}
          onCustom={(from, to) => setPeriod(from, to)}
        />
      {/snippet}
    </PageHeader>

    {#if access.planLocked}
      <PageEmpty
        kind="locked"
        title={m.dash_ui_sp_locked_title()}
        description={m.dash_sp_locked_body()}
        action={access.owner
          ? { label: m.billing_see_plans(), href: `${base}/settings/billing` }
          : null}
      />
    {:else if peopleState.status === 'empty' || (people.data && !bucket)}
      <PageEmpty
        kind="filtered"
        icon="team"
        title={m.dash_ui_sp_none_title({ period: rangeLabel })}
        description={m.dash_sp_none()}
      />
    {:else}
      <KpiGrid
        label={m.dash_sp_caption({ range: rangeLabel })}
        loading={people.isPending}
        error={people.isError && !people.data
          ? {
              message: m.dash_ui_sp_error(),
              onRetry: () => void people.refetch(),
              retrying: people.isFetching,
            }
          : null}
      >
        {#snippet lead()}
          <Kpi
            emphasis="lead"
            label={m.dash_ui_sp_net()}
            amount={bucket?.totalNetValue ?? null}
            {currency}
            sub={bucket ? m.dash_ui_sp_units({ count: bucket.totalQuantity }) : null}
            loading={people.isPending}
          >
            {#if ranked.length > 1}
              <BarList
                label={m.dash_ui_sp_ranking()}
                items={ranked}
                total={bucket?.totalNetValue}
              />
            {/if}
          </Kpi>
        {/snippet}
        {#if bucket && bucket.totalCommission !== 0}
          <Kpi
            label={m.dash_sp_col_commission()}
            amount={bucket.totalCommission}
            {currency}
            sub={reversedTotal > 0
              ? m.dash_sp_commission_reversed({ amount: fm(reversedTotal) })
              : m.dash_ui_sp_commission_sub()}
          />
        {:else}
          <Kpi
            label={m.dash_sp_col_commission()}
            value="0"
            quietLine={m.dash_ui_sp_no_commission()}
            loading={people.isPending}
          />
        {/if}
        {#if bucket && bucket.totalLineDiscounts > 0}
          <Kpi
            label={m.dash_sp_col_line_discounts()}
            amount={bucket.totalLineDiscounts}
            {currency}
            sub={m.dash_ui_sp_discount_sub({ amount: fm(bucket.totalGrossValue) })}
          />
        {/if}
      </KpiGrid>

      <Section title={m.dash_ui_sp_people()} count={bucket?.rows.length ?? null}>
        <DataTable
          model={peopleModel}
          label={m.dash_sp_caption({ range: rangeLabel })}
          status={people.isPending ? 'loading' : 'data'}
          stickyFirstColumn
          skeletonRows={5}
        />
        {#snippet footnote()}{m.dash_sp_note()}{/snippet}
      </Section>

      <Section
        title={m.dash_sp_variants_title()}
        description={m.dash_sp_variants_lead()}
        error={variants.isError && !variants.data
          ? { message: m.dash_ui_sp_error(), onRetry: () => void variants.refetch() }
          : null}
      >
        {#snippet actions()}
          <Select
            aria-label={`${m.dash_sp_filter_person()}: ${personOptions.find((o) => o.value === person)?.label ?? ''}`}
            value={person}
            placeholder={m.dash_sp_filter_everyone()}
            options={personOptions}
            onValueChange={(v) => setParams({ person: v || null })}
            class="w-56"
          />
        {/snippet}
        <DataTable
          model={variantModel}
          label={m.dash_sp_variants_caption({ range: rangeLabel })}
          status={variants.isPending ? 'loading' : 'data'}
          stickyFirstColumn
          skeletonRows={6}
        >
          {#snippet empty()}
            <p class="border-y py-6 text-sm text-muted-foreground">{m.dash_sp_variants_none()}</p>
          {/snippet}
        </DataTable>
        {#snippet footnote()}
          {#if variantBucket && variantBucket.count > variantBucket.rows.length}
            {m.dash_sp_variants_more({
              shown: String(variantBucket.rows.length),
              count: String(variantBucket.count),
            })}
          {/if}
        {/snippet}
      </Section>
    {/if}
  </div>
{/if}
