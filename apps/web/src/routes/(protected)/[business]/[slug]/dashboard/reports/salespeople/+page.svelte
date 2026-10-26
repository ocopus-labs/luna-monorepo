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
    formatMoney,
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
    Button,
    Field,
    Icon,
    PeriodStepper,
    SegmentedControl,
    Select,
    Skeleton,
    Table,
  } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * RX-33 Salespeople (Reports): sales and commission per salesperson, and
   * sales by variant (size/colour), for MANAGER+ and ACCOUNTANT. Every figure
   * is the server's, one currency at a time (a switch when the period holds
   * several); nothing is summed here. Ranges are business-zone keys in the
   * URL (`?from&to`, `?currency`, `?person`). STAFF get the forbidden state
   * and no request is made.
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
  const period = $derived(analyticsPeriodFromParams(params, today));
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
  const fm = (v: number) => formatMoney(v, currency);

  const peopleState = $derived(
    toSectionState<SalespersonSalesData>(people, { isEmpty: (d) => d.currencies.length === 0 }),
  );
  const variantsState = $derived(
    toSectionState<SalesVariantsData>(variants, {
      isEmpty: (d) => !d.currencies.some((c) => c.currency === currency && c.rows.length > 0),
    }),
  );

  const nameOf = (r: SalespersonRow) => (r.staffId === null ? m.dash_sp_no_person() : r.name);
  const personOptions = $derived([
    { value: '', label: m.dash_sp_filter_everyone() },
    ...(bucket?.rows ?? [])
      .filter((r) => r.netValue !== 0 || r.quantity !== 0)
      .map((r) => ({ value: r.staffId ?? 'none', label: nameOf(r) })),
  ]);
</script>

{#snippet tableSkeleton(rows: number, cols: number)}
  <div class="flex flex-col divide-y border-y" aria-busy="true">
    {#each Array.from({ length: rows }, (_, i) => i) as i (i)}
      <div class="flex items-center justify-between gap-4 py-3">
        <Skeleton class="h-4 w-40" />
        <div class="flex gap-6">
          {#each Array.from({ length: cols }, (_, j) => j) as j (j)}
            <Skeleton class="h-4 w-16" />
          {/each}
        </div>
      </div>
    {/each}
  </div>
{/snippet}

{#snippet quiet(text: string)}
  <p class="border-y py-8 text-center text-sm text-muted-foreground">{text}</p>
{/snippet}

{#if business && access && !access.allowed}
  <StateNotice
    icon="forbidden"
    title={m.dash_sp_forbidden_title()}
    body={m.dash_sp_forbidden_body()}
  />
{:else if business && access}
  <div class="mx-auto flex w-full max-w-6xl flex-col gap-10 pb-24 sm:pb-8" data-salespeople>
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div class="flex min-w-0 flex-col gap-1">
        <Button
          href="{base}/dashboard/reports?from={period.from}&to={period.to}"
          variant="ghost"
          size="sm"
          class="-ml-2 self-start"
          ><Icon name="arrow-left" size={16} />{m.dash_rep_title()}</Button
        >
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {m.dash_sp_title()}
        </h1>
        <p class="max-w-2xl text-[0.875rem] leading-6 text-muted-foreground">{m.dash_sp_lead()}</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        {#if currencies.length > 1}
          <SegmentedControl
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
      </div>
    </header>

    {#if access.planLocked}
      <section class="border-t pt-2" data-section="plan-locked">
        <PlanLockedNotice
          feature="full-analytics"
          tenant={base}
          owner={access.owner}
          body={m.dash_sp_locked_body()}
        />
      </section>
    {:else}
      <section aria-labelledby="people-title" class="flex flex-col gap-4" data-section="people">
        <h2 id="people-title" class="sr-only">{m.dash_sp_title()}</h2>
        <SectionView
          state={peopleState}
          noun={m.dash_sp_noun()}
          onRetry={() => void people.refetch()}
        >
          {#snippet loading()}{@render tableSkeleton(5, 4)}{/snippet}
          {#snippet empty()}{@render quiet(m.dash_sp_none())}{/snippet}
          {#snippet data()}
            {#if bucket}
              <Table.Root caption={m.dash_sp_caption({ range: rangeLabel })}>
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>{m.dash_sp_col_person()}</Table.Head>
                    <Table.Head numeric>{m.dash_sp_col_units()}</Table.Head>
                    <Table.Head numeric class="hidden md:table-cell"
                      >{m.dash_sp_col_gross()}</Table.Head
                    >
                    <Table.Head numeric class="hidden md:table-cell"
                      >{m.dash_sp_col_line_discounts()}</Table.Head
                    >
                    <Table.Head numeric>{m.dash_sp_col_net()}</Table.Head>
                    <Table.Head numeric>{m.dash_sp_col_commission()}</Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each bucket.rows as r (r.staffId ?? 'none')}
                    <Table.Row data-person={r.staffId ?? 'none'}>
                      <Table.Cell class="h-11 py-1.5">
                        <span class={r.staffId === null ? 'text-muted-foreground' : ''}
                          >{nameOf(r)}</span
                        >
                      </Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{r.quantity}</Table.Cell>
                      <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                        >{fm(r.grossValue)}</Table.Cell
                      >
                      <Table.Cell
                        numeric
                        class="hidden h-11 py-1.5 text-muted-foreground md:table-cell"
                        >{r.lineDiscounts > 0 ? fm(-r.lineDiscounts) : '—'}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5 font-medium"
                        >{fm(r.netValue)}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5">
                        <span class="flex flex-col items-end">
                          <span>{r.commission.lines || r.commission.reversed ? fm(r.commission.net) : '—'}</span>
                          {#if r.commission.reversed > 0}
                            <span class="text-[0.75rem] text-muted-foreground"
                              >{m.dash_sp_commission_reversed({
                                amount: fm(r.commission.reversed),
                              })}</span
                            >
                          {/if}
                        </span>
                      </Table.Cell>
                    </Table.Row>
                  {/each}
                  <Table.Row class="border-t font-medium" data-total>
                    <Table.Cell class="h-11 py-1.5">{m.dash_sp_total()}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5">{bucket.totalQuantity}</Table.Cell>
                    <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                      >{fm(bucket.totalGrossValue)}</Table.Cell
                    >
                    <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                      >{bucket.totalLineDiscounts > 0
                        ? fm(-bucket.totalLineDiscounts)
                        : '—'}</Table.Cell
                    >
                    <Table.Cell numeric class="h-11 py-1.5">{fm(bucket.totalNetValue)}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5"
                      >{fm(bucket.totalCommission)}</Table.Cell
                    >
                  </Table.Row>
                </Table.Body>
              </Table.Root>
            {:else}
              {@render quiet(m.dash_sp_none())}
            {/if}
            <p class="max-w-3xl text-[0.8125rem] leading-6 text-muted-foreground">
              {m.dash_sp_note()}
            </p>
          {/snippet}
        </SectionView>
      </section>

      <section
        aria-labelledby="variants-title"
        class="flex flex-col gap-4 border-t pt-8"
        data-section="variants"
      >
        <div class="flex flex-wrap items-end justify-between gap-4">
          <div class="flex min-w-0 flex-col gap-1">
            <h2 id="variants-title" class="text-lg font-semibold text-foreground">
              {m.dash_sp_variants_title()}
            </h2>
            <p class="text-[0.875rem] leading-6 text-muted-foreground">
              {m.dash_sp_variants_lead()}
            </p>
          </div>
          <Field.Root class="w-56">
            <Field.Label>{m.dash_sp_filter_person()}</Field.Label>
            <Select
              value={person}
              options={personOptions}
              onValueChange={(v) => setParams({ person: v || null })}
            />
          </Field.Root>
        </div>
        <SectionView
          state={variantsState}
          noun={m.dash_sp_noun_variants()}
          onRetry={() => void variants.refetch()}
        >
          {#snippet loading()}{@render tableSkeleton(6, 3)}{/snippet}
          {#snippet empty()}{@render quiet(m.dash_sp_variants_none())}{/snippet}
          {#snippet data()}
            {#if variantBucket}
              <Table.Root caption={m.dash_sp_variants_caption({ range: rangeLabel })}>
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>{m.dash_sp_col_item()}</Table.Head>
                    <Table.Head>{m.dash_sp_col_variant()}</Table.Head>
                    <Table.Head class="hidden md:table-cell">{m.dash_sp_col_sku()}</Table.Head>
                    <Table.Head numeric>{m.dash_sp_col_units()}</Table.Head>
                    <Table.Head numeric>{m.dash_sp_col_net()}</Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each variantBucket.rows as v (`${v.itemKey}|${v.variantId ?? ''}`)}
                    <Table.Row>
                      <Table.Cell class="h-11 py-1.5"
                        >{v.itemName ?? m.dash_sp_unnamed_item()}</Table.Cell
                      >
                      <Table.Cell class="h-11 py-1.5">
                        <span class={v.variantId ? '' : 'text-muted-foreground'}
                          >{v.variantLabel ?? m.dash_sp_no_variant()}</span
                        >
                      </Table.Cell>
                      <Table.Cell
                        class="hidden h-11 py-1.5 font-mono text-[0.8125rem] text-muted-foreground md:table-cell"
                        >{v.sku ?? '—'}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5">{v.quantity}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5 font-medium"
                        >{fm(v.netValue)}</Table.Cell
                      >
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
              {#if variantBucket.count > variantBucket.rows.length}
                <p class="text-[0.8125rem] text-muted-foreground">
                  {m.dash_sp_variants_more({
                    shown: String(variantBucket.rows.length),
                    count: String(variantBucket.count),
                  })}
                </p>
              {/if}
            {:else}
              {@render quiet(m.dash_sp_variants_none())}
            {/if}
          {/snippet}
        </SectionView>
      </section>
    {/if}
  </div>
{/if}
