<script lang="ts">
  import {
    adminRevenueKeys,
    countDelta,
    fetchAdminAnalytics,
    formatMoney,
    formatMoneyCompact,
    type AdminAnalytics,
    type TenantSalesBucket,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Button,
    ErrorState,
    Field,
    FigureStrip,
    Input,
    Select,
    Skeleton,
    Table,
    type Figure,
  } from '@ocopus/ui';
  import { TrendChart, type TrendDatum } from '@ocopus/ui/charts';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { businessTypeLabel } from '$lib/admin/format';
  import { setUrlParams } from '$lib/admin/url';
  import { dayLabel, dayLongLabel, daysBetween, istDay, shiftDay } from '$lib/admin/months';
  import { count } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa11 Analytics (platform-admin §7 P11, §15.1, PRD 18 ADM-FR-28/32/33):
   * what businesses sold, per currency, each business on its own day, with
   * the previous range of equal length beside it; top businesses within
   * each currency, linking to their admin page. Tenant sales are the
   * businesses' money, never the platform's revenue. At most 366 days.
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
      return;
    }
    editing = false;
    const n = Number(value);
    setUrlParams(page.url, { from: shiftDay(today, -(n - 1)), to: today });
  }
  function apply() {
    if (customError) return;
    editing = false;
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
  const vsWords = $derived(`vs previous ${days === 1 ? 'day' : `${count(days)} days`}`);
  const rangeWords = $derived(
    range.from === range.to
      ? dayLongLabel(range.from)
      : `${dayLongLabel(range.from)} to ${dayLongLabel(range.to)}`,
  );

  function moneyDelta(
    cur: TenantSalesBucket | undefined,
    prev: TenantSalesBucket | undefined,
    currency: string,
  ) {
    const a = Number(cur?.netSales ?? 0);
    const b = Number(prev?.netSales ?? 0);
    if (b === 0)
      return {
        direction: a === 0 ? ('flat' as const) : ('new' as const),
        amount: a === 0 ? 'No change' : 'New',
      };
    const d = a - b;
    const pct = Math.round((d / Math.abs(b)) * 100);
    return {
      direction: d > 0 ? ('up' as const) : d < 0 ? ('down' as const) : ('flat' as const),
      amount: `${formatMoney(Math.abs(d).toFixed(2), currency)} (${Math.abs(pct)}%)`,
    };
  }
  function countDir(a: number, b: number) {
    return b === 0
      ? a === 0
        ? ('flat' as const)
        : ('new' as const)
      : a > b
        ? ('up' as const)
        : a < b
          ? ('down' as const)
          : ('flat' as const);
  }

  const figures = $derived.by((): { lead: Figure; rest: Figure[] } => {
    const d: AdminAnalytics | undefined = data.data;
    const inr = d?.buckets.find((b) => b.currency === 'INR');
    const inrPrev = d?.previousBuckets.find((b) => b.currency === 'INR');
    const val = (f: (x: AdminAnalytics) => string) => (data.isError ? null : d ? f(d) : null);
    const md = moneyDelta(inr, inrPrev, 'INR');
    return {
      lead: {
        id: 'sales',
        label: 'Tenant sales',
        value: val(() => formatMoney(inr?.netSales ?? '0.00', 'INR')),
        hint: inr
          ? `INR · ${count(inr.businesses)} ${inr.businesses === 1 ? 'business' : 'businesses'}`
          : 'INR',
        title:
          'Net sales of every business (invoices minus credit notes), each on its own day, in its own currency. Other currencies are listed separately, never added.',
        delta: d ? { direction: md.direction, amount: md.amount, context: vsWords } : null,
      },
      rest: [
        {
          id: 'bills',
          label: 'Bills',
          value: val(() => count(inr?.bills ?? 0)),
          hint: 'INR businesses',
          delta: d
            ? {
                direction: countDir(inr?.bills ?? 0, inrPrev?.bills ?? 0),
                amount: countDelta(inr?.bills ?? 0, inrPrev?.bills ?? 0),
                context: vsWords,
              }
            : null,
        },
        {
          id: 'biz',
          label: 'New businesses',
          value: val((x) => count(x.newBusinesses.current)),
          delta: d
            ? {
                direction: countDir(d.newBusinesses.current, d.newBusinesses.previous),
                amount: countDelta(d.newBusinesses.current, d.newBusinesses.previous),
                context: vsWords,
              }
            : null,
          link: { href: '/admin/businesses', label: 'View details' },
        },
        {
          id: 'users',
          label: 'New users',
          value: val((x) => count(x.newUsers.current)),
          delta: d
            ? {
                direction: countDir(d.newUsers.current, d.newUsers.previous),
                amount: countDelta(d.newUsers.current, d.newUsers.previous),
                context: vsWords,
              }
            : null,
          link: { href: '/admin/users', label: 'View details' },
        },
      ],
    };
  });

  const others = $derived((data.data?.buckets ?? []).filter((b) => b.currency !== 'INR'));
  const trendOf = (currency: string): TrendDatum[] =>
    (data.data?.series.find((s) => s.currency === currency)?.days ?? []).map((x) => ({
      id: x.date,
      label: dayLabel(x.date),
      longLabel: dayLongLabel(x.date),
      value: Number(x.netSales),
      display: { value: formatMoney(x.netSales, currency) },
    }));
  const seriesCurrencies = $derived((data.data?.series ?? []).map((s) => s.currency));
</script>

<svelte:head><title>Analytics · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader
    title="Analytics"
    lead="What businesses on the platform sold, per currency, each on its own business day. This is their money, not platform revenue."
    class="pb-0 sm:pb-0"
  />

  <div class="flex flex-wrap items-end gap-3" role="group" aria-label="Range">
    <Field.Root class="w-48">
      <Field.Label>Range</Field.Label>
      <Select options={PRESETS} value={editing ? 'custom' : preset} onValueChange={choose} />
    </Field.Root>
    {#if editing || preset === 'custom'}
      <Field.Root class="w-44">
        <Field.Label>From</Field.Label>
        <Input
          type="date"
          max={today}
          value={customFrom}
          oninput={(e) => {
            editing = true;
            customFrom = (e.currentTarget as HTMLInputElement).value;
          }}
        />
      </Field.Root>
      <Field.Root class="w-44">
        <Field.Label>To</Field.Label>
        <Input
          type="date"
          max={today}
          value={customTo}
          oninput={(e) => {
            editing = true;
            customTo = (e.currentTarget as HTMLInputElement).value;
          }}
        />
      </Field.Root>
      <Button onclick={apply} disabled={!!customError || !editing}>Apply</Button>
      {#if editing && customError}
        <p class="pb-2.5 text-sm text-destructive" role="status">{customError}</p>
      {/if}
    {/if}
    <p class="pb-2.5 text-sm text-muted-foreground sm:ml-auto">{rangeWords}</p>
  </div>

  <FigureStrip
    label="Platform figures for the range"
    lead={figures.lead}
    figures={figures.rest}
    loading={data.isPending}
    onRetry={data.isError ? () => data.refetch() : null}
  />

  {#if others.length > 0}
    <section aria-labelledby="currencies" class="flex flex-col gap-3">
      <h2 id="currencies" class="text-base font-semibold text-foreground">Other currencies</h2>
      <Table.Root label="Tenant sales in other currencies">
        <Table.Header>
          <tr class="border-b">
            <Table.Head>Currency</Table.Head>
            <Table.Head numeric>Tenant sales</Table.Head>
            <Table.Head numeric>Previous</Table.Head>
            <Table.Head numeric>Bills</Table.Head>
            <Table.Head numeric>Businesses</Table.Head>
          </tr>
        </Table.Header>
        <Table.Body>
          {#each others as b (b.currency)}
            {@const prev = data.data?.previousBuckets.find((p) => p.currency === b.currency)}
            <Table.Row>
              <Table.Cell class="h-12 font-mono text-sm">{b.currency}</Table.Cell>
              <Table.Cell numeric class="text-sm font-medium tabular-nums"
                >{formatMoney(b.netSales, b.currency)}</Table.Cell
              >
              <Table.Cell numeric class="text-sm text-muted-foreground tabular-nums"
                >{formatMoney(prev?.netSales ?? '0.00', b.currency)}</Table.Cell
              >
              <Table.Cell numeric class="text-sm tabular-nums">{count(b.bills)}</Table.Cell>
              <Table.Cell numeric class="text-sm tabular-nums">{count(b.businesses)}</Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    </section>
  {/if}

  <section aria-labelledby="trend" class="flex flex-col gap-4">
    <h2 id="trend" class="text-base font-semibold text-foreground">Tenant sales by day</h2>
    {#if section.current.status === 'loading'}
      <Skeleton class="h-64 w-full rounded-lg" />
    {:else if section.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load analytics"
        message={section.current.error.message}
        onRetry={() => data.refetch()}
        retrying={data.isFetching}
        class="items-start text-left"
      />
    {:else if seriesCurrencies.length === 0}
      <p class="border-y py-4 text-sm text-muted-foreground">No sales in this range.</p>
    {:else}
      {#each seriesCurrencies as cur (cur)}
        <div class="flex flex-col gap-2">
          {#if seriesCurrencies.length > 1}<h3 class="text-sm font-medium text-muted-foreground">
              {cur}
            </h3>{/if}
          <TrendChart
            label="Tenant net sales by day in {cur}, {rangeWords}"
            categoryLabel="Day"
            valueLabel="Tenant sales"
            data={trendOf(cur)}
            pendingTail={range.to === today}
            formatTick={(n) => formatMoneyCompact(n, cur)}
            class="h-64"
          />
        </div>
      {/each}
    {/if}
  </section>

  <section aria-labelledby="top" class="flex flex-col gap-4">
    <div class="flex flex-col gap-1">
      <h2 id="top" class="text-base font-semibold text-foreground">Top businesses</h2>
      <p class="text-sm text-muted-foreground">By net sales, ranked within each currency.</p>
    </div>
    {#if section.current.status === 'loading'}
      <TableSkeleton
        label="Loading top businesses"
        headers={['Business', 'Type', 'Bills', 'Net sales']}
        rows={5}
      />
    {:else if section.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load top businesses"
        message={section.current.error.message}
        onRetry={() => data.refetch()}
        retrying={data.isFetching}
        class="items-start text-left"
      />
    {:else if data.data}
      {#if data.data.top.length === 0}
        <p class="border-y py-4 text-sm text-muted-foreground">
          No business sold anything in this range.
        </p>
      {/if}
      {#each data.data.top as group (group.currency)}
        <Table.Root label="Top businesses by net sales in {group.currency}" rowNavigation>
          <Table.Header>
            <tr class="border-b">
              <Table.Head>Business</Table.Head>
              <Table.Head>Type</Table.Head>
              <Table.Head numeric>Bills</Table.Head>
              <Table.Head numeric>Net sales ({group.currency})</Table.Head>
            </tr>
          </Table.Header>
          <Table.Body>
            {#each group.businesses as b, i (b.businessId)}
              <Table.Row>
                <Table.Cell class="h-12">
                  <a
                    href="/admin/businesses/{b.businessId}"
                    data-row-primary
                    class="flex items-center gap-3 text-sm font-medium text-foreground hover:underline"
                  >
                    <span class="w-5 text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                    {b.businessName}
                  </a>
                </Table.Cell>
                <Table.Cell class="text-sm text-muted-foreground"
                  >{businessTypeLabel(b.businessType)}</Table.Cell
                >
                <Table.Cell numeric class="text-sm tabular-nums">{count(b.bills)}</Table.Cell>
                <Table.Cell numeric class="text-sm font-medium tabular-nums"
                  >{formatMoney(b.netSales, b.currency)}</Table.Cell
                >
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      {/each}
    {/if}
  </section>
</div>
