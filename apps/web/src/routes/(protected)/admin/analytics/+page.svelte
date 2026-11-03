<script lang="ts">
  import {
    adminRevenueKeys,
    fetchAdminAnalytics,
    formatMoney,
    formatMoneyCompact,
    type AdminAnalytics,
    type TenantSalesBucket,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    Field,
    Input,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    Popover,
    Section,
    Select,
    countColumn,
    createDataTable,
    deltaText,
    moneyColumn,
    textColumn,
  } from '@ocopus/ui';
  import { TrendChart, type TrendDatum } from '@ocopus/ui/charts';
  import { page } from '$app/state';
  import { businessTypeLabel } from '$lib/admin/format';
  import { setUrlParams } from '$lib/admin/url';
  import { dayLabel, dayLongLabel, daysBetween, istDay, shiftDay } from '$lib/admin/months';
  import { count } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa11 Analytics (platform-admin §7 P11, §15.1, PRD 18 ADM-FR-28/32/33;
   * UI-4g Report): what businesses sold, per currency, each business on its
   * own day, against the previous range of equal length; top businesses
   * within each currency, linking to their admin page. Tenant sales are the
   * businesses' money, never the platform's revenue. At most 366 days; the
   * range lives in the URL.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const today = istDay();
  const MAX_DAYS = 366;

  const PRESETS = [
    { value: '7', label: 'Last 7 days' },
    { value: '30', label: 'Last 30 days' },
    { value: '90', label: 'Last 90 days' },
    { value: '365', label: 'Last 12 months' },
    { value: 'custom', label: 'Custom range' },
  ] as const;

  const urlFrom = $derived(page.url.searchParams.get('from'));
  const urlTo = $derived(page.url.searchParams.get('to'));
  const range = $derived.by(() => {
    const ok = (k: string | null) => !!k && /^\d{4}-\d{2}-\d{2}$/.test(k);
    if (
      ok(urlFrom) &&
      ok(urlTo) &&
      urlFrom! <= urlTo! &&
      daysBetween(urlFrom!, urlTo!) <= MAX_DAYS
    ) {
      return { from: urlFrom!, to: urlTo! };
    }
    return { from: shiftDay(today, -29), to: today };
  });
  const preset = $derived.by(() => {
    if (range.to !== today) return 'custom';
    const n = daysBetween(range.from, range.to);
    return PRESETS.find((p) => p.value === String(n))?.value ?? 'custom';
  });

  let customFrom = $state('');
  let customTo = $state('');
  let editing = $state(false);
  let customOpen = $state(false);
  $effect(() => {
    if (!editing) {
      customFrom = range.from;
      customTo = range.to;
    }
  });
  const customError = $derived.by(() => {
    if (!customFrom || !customTo) return 'Choose both dates.';
    if (customFrom > customTo) return 'The start must be on or before the end.';
    if (customTo > today) return 'The end can’t be after today.';
    if (daysBetween(customFrom, customTo) > MAX_DAYS) return `At most ${MAX_DAYS} days.`;
    return null;
  });

  function choose(value: string) {
    if (value === 'custom') {
      editing = true;
      customOpen = true;
      return;
    }
    editing = false;
    const n = Number(value);
    setUrlParams(page.url, { from: shiftDay(today, -(n - 1)), to: today });
  }
  function apply() {
    if (customError) return;
    editing = false;
    customOpen = false;
    setUrlParams(page.url, { from: customFrom, to: customTo });
  }

  const data = createQuery(() => ({
    queryKey: adminRevenueKeys.analytics(range.from, range.to),
    queryFn: () => fetchAdminAnalytics(client, range.from, range.to),
    staleTime: 0,
  }));
  const section = sectionState(
    () => data,
    () => ({ isEmpty: () => false }),
  );

  const days = $derived(daysBetween(range.from, range.to));
  const vs = $derived(`vs previous ${days === 1 ? 'day' : `${count(days)} days`}`);
  const rangeWords = $derived(
    range.from === range.to
      ? dayLongLabel(range.from)
      : `${dayLongLabel(range.from)} to ${dayLongLabel(range.to)}`,
  );

  const d = $derived<AdminAnalytics | undefined>(data.data);
  const inr = $derived<TenantSalesBucket | undefined>(d?.buckets.find((b) => b.currency === 'INR'));
  const inrPrev = $derived(d?.previousBuckets.find((b) => b.currency === 'INR'));

  const others = $derived((d?.buckets ?? []).filter((b) => b.currency !== 'INR'));
  const trendOf = (currency: string): TrendDatum[] =>
    (d?.series.find((s) => s.currency === currency)?.days ?? []).map((x) => ({
      id: x.date,
      label: dayLabel(x.date),
      longLabel: dayLongLabel(x.date),
      value: Number(x.netSales),
      display: { value: formatMoney(x.netSales, currency) },
    }));
  const seriesCurrencies = $derived((d?.series ?? []).map((s) => s.currency));

  const otherModel = createDataTable<TenantSalesBucket>({
    get data() {
      return others;
    },
    getRowId: (b) => b.currency,
    columns: [
      textColumn<TenantSalesBucket>({
        id: 'currency',
        header: 'Currency',
        value: (b) => b.currency,
        primary: true,
        def: { enableSorting: false },
      }),
      moneyColumn<TenantSalesBucket>({
        id: 'sales',
        header: 'Tenant sales',
        amount: (b) => b.netSales,
        currency: (b) => b.currency,
        sub: (b) => {
          const prev = d?.previousBuckets.find((p) => p.currency === b.currency);
          return prev ? `${formatMoney(prev.netSales, b.currency)} before` : null;
        },
        def: { enableSorting: false, size: 170 },
      }),
      countColumn<TenantSalesBucket>({
        id: 'bills',
        header: 'Bills',
        count: (b) => b.bills,
        def: { enableSorting: false, size: 110 },
      }),
      countColumn<TenantSalesBucket>({
        id: 'businesses',
        header: 'Businesses',
        count: (b) => b.businesses,
        def: { enableSorting: false, size: 120 },
      }),
    ],
  });

  type Group = AdminAnalytics['top'][number];
  type TopRow = Group['businesses'][number] & { rank: number };
  const topRows = $derived<TopRow[]>(
    (d?.top ?? []).flatMap((g: Group) => g.businesses.map((b, i) => ({ ...b, rank: i + 1 }))),
  );
  const topModel = createDataTable<TopRow>({
    get data() {
      return topRows;
    },
    getRowId: (b) => `${b.currency}-${b.businessId}`,
    columns: [
      textColumn<TopRow>({
        id: 'business',
        header: 'Business',
        value: (b) => `${b.rank}. ${b.businessName}`,
        sub: (b) => businessTypeLabel(b.businessType),
        primary: true,
        def: { enableSorting: false },
      }),
      countColumn<TopRow>({
        id: 'bills',
        header: 'Bills',
        count: (b) => b.bills,
        def: { enableSorting: false, size: 110 },
      }),
      moneyColumn<TopRow>({
        id: 'sales',
        header: 'Net sales',
        amount: (b) => b.netSales,
        currency: (b) => b.currency,
        def: { enableSorting: false, size: 160 },
      }),
    ],
  });
  const error = $derived(
    data.isError && !d
      ? {
          message: "Couldn't load analytics.",
          onRetry: () => void data.refetch(),
          retrying: data.isFetching,
        }
      : null,
  );
</script>

<svelte:head><title>Analytics · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader
    title="Analytics"
    description="What businesses on the platform sold, each on its own business day. This is their money, not platform revenue."
  >
    {#snippet meta()}{rangeWords}, compared with the {days === 1 ? 'day' : `${count(days)} days`} before{/snippet}
    {#snippet actions()}
      <Popover.Root bind:open={customOpen}>
        <Popover.Trigger>
          {#snippet child({ props })}
            <span {...props} class="contents">
              <Select
                class="w-48"
                aria-label="Range"
                options={PRESETS}
                value={editing ? 'custom' : preset}
                onValueChange={choose}
              />
            </span>
          {/snippet}
        </Popover.Trigger>
        <Popover.Content align="end" sideOffset={6} class="flex w-80 flex-col gap-3 p-4">
          <p class="text-sm font-medium text-foreground">Range, India time</p>
          <div class="grid grid-cols-2 gap-3">
            <Field.Root>
              <Field.Label>From</Field.Label>
              <Input type="date" max={today} bind:value={customFrom} />
            </Field.Root>
            <Field.Root invalid={!!customError}>
              <Field.Label>To</Field.Label>
              <Input type="date" max={today} bind:value={customTo} />
              {#if customError}<Field.Error>{customError}</Field.Error>{/if}
            </Field.Root>
          </div>
          <div class="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              onclick={() => {
                customOpen = false;
                editing = false;
              }}>Cancel</Button
            >
            <Button size="sm" onclick={apply} disabled={!!customError}>Apply</Button>
          </div>
        </Popover.Content>
      </Popover.Root>
    {/snippet}
  </PageHeader>

  <KpiGrid label="Platform figures for the range" loading={data.isPending} {error}>
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label="Tenant sales"
        amount={inr?.netSales ?? (d ? '0' : null)}
        currency="INR"
        sub={inr
          ? `${count(inr.businesses)} ${inr.businesses === 1 ? 'business' : 'businesses'} sold in INR`
          : d
            ? 'No business sold in INR'
            : null}
        delta={d ? deltaText(inr?.netSales ?? 0, inrPrev?.netSales ?? 0, { vs }) : null}
      />
    {/snippet}
    {#if d}
      <Kpi
        label="Bills"
        value={count(inr?.bills ?? 0)}
        sub="INR businesses"
        delta={deltaText(inr?.bills ?? 0, inrPrev?.bills ?? 0, { vs })}
      />
      <Kpi
        label="New businesses"
        value={count(d.newBusinesses.current)}
        delta={deltaText(d.newBusinesses.current, d.newBusinesses.previous, { vs })}
        sub={d.newBusinesses.previous === 0 ? 'None in the range before' : null}
        action={d.newBusinesses.current > 0
          ? { href: `/admin/businesses?from=${range.from}&to=${range.to}`, label: 'See them' }
          : null}
      />
      <Kpi
        label="New users"
        value={count(d.newUsers.current)}
        delta={deltaText(d.newUsers.current, d.newUsers.previous, { vs })}
        sub={d.newUsers.previous === 0 ? 'None in the range before' : null}
        action={d.newUsers.current > 0
          ? { href: `/admin/users?from=${range.from}&to=${range.to}`, label: 'See them' }
          : null}
      />
    {/if}
  </KpiGrid>

  <Section
    title="Tenant sales by day"
    description="Net sales (invoices minus credit notes), each business on its own day, in its own currency."
    loading={section.current.status === 'loading'}
    {error}
  >
    {#if seriesCurrencies.length === 0}
      <PageEmpty
        kind="filtered"
        level={3}
        title="No sales from {rangeWords}"
        action={preset === '30'
          ? null
          : { label: 'Back to the last 30 days', onclick: () => choose('30') }}
      />
    {:else}
      <div class="flex flex-col gap-6">
        {#each seriesCurrencies as cur (cur)}
          <TrendChart
            label="Tenant net sales by day in {cur}, {rangeWords}"
            categoryLabel="Day"
            valueLabel={seriesCurrencies.length > 1 ? `Tenant sales (${cur})` : 'Tenant sales'}
            data={trendOf(cur)}
            pendingTail={range.to === today}
            formatTick={(n) => formatMoneyCompact(n, cur)}
            class="h-64"
          />
        {/each}
      </div>
    {/if}
  </Section>

  {#if others.length > 0}
    <Section
      title="Other currencies"
      description="Never added to INR: each currency stands on its own."
    >
      <DataTable model={otherModel} label="Tenant sales in other currencies" />
    </Section>
  {/if}

  <Section
    title="Top businesses"
    description="By net sales, ranked within each currency."
    loading={section.current.status === 'loading'}
    {error}
  >
    {#if d && d.top.length === 0}
      <PageEmpty kind="filtered" level={3} title="No business sold anything from {rangeWords}" />
    {/if}
    {#if topRows.length > 0}
      <DataTable
        model={topModel}
        label="Top businesses by net sales"
        rowHref={(b) => `/admin/businesses/${b.businessId}`}
        rowLabel={(b) => b.businessName}
      />
    {/if}
  </Section>
</div>
