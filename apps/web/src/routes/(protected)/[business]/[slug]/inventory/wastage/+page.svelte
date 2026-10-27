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
    formatMoney,
    formatQuantity,
    periodFromParams,
    periodLabel,
    presetPeriod,
    stepPeriod,
    toSectionState,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    EmptyState,
    FigureStrip,
    Icon,
    PeriodStepper,
    Skeleton,
    cn,
    type Figure,
  } from '@ocopus/ui';
  import { BarList, type BarListItem } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { reasonLabel } from '$lib/inventory/format';
  import InventoryHeader from '$lib/inventory/InventoryHeader.svelte';
  import WasteQuickDialog from '$lib/inventory/WasteQuickDialog.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Wastage (inventory-brief §5.6): what was thrown away and why, this week
   * by default. The strip leads with the ₹ for cost roles (STAFF see counts
   * only, D19), waste by reason is a bar list, then the log with the order
   * for a void after prep. Log waste (STAFF+) picks the item, then the usual
   * waste dialog.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const period = $derived(
    params.get('from') ? periodFromParams(params, today) : presetPeriod('this_week', today),
  );
  const label = $derived(periodLabel(period, today));
  const PAGE_SIZE = 50;
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const range = $derived({
    from: period.from,
    to: period.to,
    offset: (pageNo - 1) * PAGE_SIZE,
  });

  const report = createQuery(() => ({
    queryKey: countKeys.wastage(p?.businessId ?? '', range),
    queryFn: () => fetchWastage(client, p!.businessId, { ...range, limit: PAGE_SIZE }),
    enabled: !!p && !!access?.wastage && !!today,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchWastage>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const section = $derived(toSectionState(report, { isEmpty: () => false }));
  const r = $derived(report.data);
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
  const lead = $derived<Figure>(
    access?.seeCost
      ? {
          id: 'value',
          label: m.inv_move_waste(),
          value: r?.totalValue ? formatMoney(r.totalValue, cur) : null,
          hint: r ? m.inv_entries({ count: r.total }) : null,
        }
      : {
          id: 'count',
          label: m.inv_waste_logged(),
          value: r ? String(r.total) : null,
          hint: m.inv_entries_word(),
        },
  );
  const top = $derived((r?.byReason ?? []).slice(0, 3));
  const figures = $derived<Figure[]>(
    top.map((g) => ({
      id: g.reasonCode,
      label: reasonLabel(g.reasonCode),
      value: access?.seeCost && g.value ? formatMoney(g.value, cur) : String(g.count),
      hint: access?.seeCost ? m.inv_entries({ count: g.count }) : null,
    })),
  );
  const TONES = [1, 2, 3, 4, 5, 6, 7, 8] as const;
  const reasons = $derived<BarListItem[]>(
    (r?.byReason ?? []).map((g, i) => ({
      id: g.reasonCode,
      label: reasonLabel(g.reasonCode),
      value: access?.seeCost ? chartNumber(g.value) : g.count,
      display: access?.seeCost && g.value ? formatMoney(g.value, cur) : String(g.count),
      tone: TONES[i % TONES.length]!,
      hint: access?.seeCost ? m.inv_entries({ count: g.count }) : null,
    })),
  );
  const reasonTotal = $derived(
    access?.seeCost
      ? chartNumber(r?.totalValue)
      : (r?.byReason ?? []).reduce((s, g) => s + g.count, 0),
  );
  const clock = (iso: string) =>
    `${shortDay(dateKey(iso, { timeZone: p?.timezone }))}, ${formatTime(iso, { timeZone: p?.timezone })}`;
</script>

<svelte:head
  ><title
    >{m.inv_tab_wastage({ vertical: businessVertical() })} · {m.inv_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.wastage}
  <InventoryHeader
    page={p}
    {access}
    current="wastage"
    title={m.inv_tab_wastage({ vertical: businessVertical() })}
    lead={m.inv_waste_lead_short()}
  />
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="inventory" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled'
        ? m.inv_off_title()
        : m.inv_waste_forbidden_title()}
      body={access.reason === 'feature_disabled'
        ? m.inv_off_body_short()
        : m.inv_forbidden_body_short({ business: p.businessName })}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <InventoryHeader page={p} {access} current="wastage" lead={m.inv_waste_lead()}>
      {#snippet actions()}
        {#if access.move}
          <Button onclick={() => (logging = true)} class="max-sm:hidden"
            ><Icon name="trash" size={16} />{m.inv_log_waste()}</Button
          >
        {/if}
      {/snippet}
    </InventoryHeader>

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

    <SectionView
      state={section}
      noun={m.inv_noun_wastage_log()}
      featureLabel={m.inv_title()}
      onRetry={() => report.refetch()}
      retrying={report.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <FigureStrip
            label={m.inv_tab_wastage({ vertical: businessVertical() })}
            loading
            {lead}
            figures={[]}
          />
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3, 4] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-40" /><Skeleton
                  class="ml-auto h-4 w-16"
                />
              </div>
            {/each}
          </div>
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(d)}
        <div class={cn('flex flex-col gap-10', report.isFetching && 'opacity-70')}>
          <FigureStrip label={m.inv_waste_strip({ label })} loading={false} {lead} {figures} />
          {#if d.total === 0}
            <EmptyState
              icon="inventory"
              align="start"
              title={m.inv_waste_empty_title({ period: label.toLowerCase() })}
              description={m.inv_waste_empty_desc()}
            >
              {#snippet actions()}
                {#if access.move}<Button variant="outline" onclick={() => (logging = true)}
                    >{m.inv_log_waste()}</Button
                  >{/if}
              {/snippet}
            </EmptyState>
          {:else}
            <div class="grid grid-cols-1 gap-10 xl:grid-cols-[minmax(0,20rem)_1fr]">
              <section aria-labelledby="reason-h" class="flex min-w-0 flex-col gap-3">
                <h2 id="reason-h" class="text-base font-semibold text-foreground">
                  {m.inv_by_reason()}
                </h2>
                <BarList
                  label={m.inv_waste_by_reason_label({ label })}
                  items={reasons}
                  total={reasonTotal}
                />
              </section>
              <section aria-labelledby="log-h" class="flex min-w-0 flex-col gap-3">
                <h2 id="log-h" class="text-base font-semibold text-foreground">{m.inv_log()}</h2>
                <div class="overflow-x-auto max-md:hidden">
                  <table class="w-full border-collapse text-[0.875rem]">
                    <caption class="sr-only">{m.inv_waste_caption()}</caption>
                    <thead>
                      <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                        <th scope="col" class="py-2 pr-3 font-medium">{m.inv_time()}</th>
                        <th scope="col" class="py-2 pr-3 font-medium">{m.inv_item()}</th>
                        <th scope="col" class="py-2 pr-3 text-right font-medium"
                          >{m.inv_qty_placeholder()}</th
                        >
                        <th scope="col" class="py-2 pr-3 font-medium">{m.common_reason()}</th>
                        <th scope="col" class="py-2 pr-3 font-medium max-xl:hidden">{m.inv_by()}</th
                        >
                        {#if access.seeCost}<th scope="col" class="py-2 text-right font-medium"
                            >{m.inv_value()}</th
                          >{/if}
                      </tr>
                    </thead>
                    <tbody class="divide-y">
                      {#each d.rows as w (w.id)}
                        <tr>
                          <td class="py-3 pr-3 whitespace-nowrap text-muted-foreground tabular-nums"
                            >{clock(w.performedAt)}</td
                          >
                          <td class="py-3 pr-3 font-medium text-foreground">{w.name}</td>
                          <td class="py-3 pr-3 text-right text-foreground tabular-nums"
                            >{formatQuantity(w.qtyBase, w.baseUnit, w.displayUnit)}</td
                          >
                          <td class="py-3 pr-3 text-muted-foreground">
                            {w.reasonCode ? reasonLabel(w.reasonCode) : '—'}
                            {#if w.orderId}
                              · <Button
                                variant="link"
                                size="sm"
                                class="px-0 text-foreground"
                                href={`${p.tenant}/orders/${w.orderId}`}
                                >{m.inv_move_order({ number: w.orderNumber ?? '' })}</Button
                              >
                            {/if}
                            {#if w.note}<span class="block text-xs">{w.note}</span>{/if}
                          </td>
                          <td class="py-3 pr-3 text-muted-foreground max-lg:hidden"
                            >{w.performedBy}</td
                          >
                          {#if access.seeCost}
                            <td class="py-3 text-right text-foreground tabular-nums"
                              >{w.value ? formatMoney(w.value, cur) : '—'}</td
                            >
                          {/if}
                        </tr>
                      {/each}
                    </tbody>
                  </table>
                </div>
                <ul class="divide-y border-y md:hidden" aria-label={m.inv_waste_logged()}>
                  {#each d.rows as w (w.id)}
                    <li class="flex items-start justify-between gap-3 py-3">
                      <span class="flex min-w-0 flex-col gap-1">
                        <span class="truncate text-[0.9375rem] font-medium text-foreground"
                          >{w.name} · {formatQuantity(w.qtyBase, w.baseUnit, w.displayUnit)}</span
                        >
                        <span class="text-xs text-muted-foreground"
                          >{w.reasonCode ? reasonLabel(w.reasonCode) : '—'}{w.orderNumber
                            ? ` · ${m.inv_order_lower({ number: w.orderNumber })}`
                            : ''} · {clock(w.performedAt)}</span
                        >
                      </span>
                      {#if access.seeCost && w.value}
                        <span class="shrink-0 text-sm text-foreground tabular-nums"
                          >{formatMoney(w.value, cur)}</span
                        >
                      {/if}
                    </li>
                  {/each}
                </ul>
                {#if d.total > PAGE_SIZE}
                  <nav
                    class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
                    aria-label={m.inv_pages()}
                  >
                    <span class="tabular-nums" role="status"
                      >{m.inv_range_of({
                        first: (pageNo - 1) * PAGE_SIZE + 1,
                        last: Math.min(d.total, pageNo * PAGE_SIZE),
                        total: d.total,
                      })}</span
                    >
                    <span class="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pageNo <= 1}
                        href={`?from=${period.from}&to=${period.to}&page=${pageNo - 1}`}
                        ><Icon name="chevron-left" size={16} />{m.inv_previous()}</Button
                      >
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pageNo * PAGE_SIZE >= d.total}
                        href={`?from=${period.from}&to=${period.to}&page=${pageNo + 1}`}
                        >{m.inv_next()}<Icon name="chevron-right" size={16} /></Button
                      >
                    </span>
                  </nav>
                {/if}
              </section>
            </div>
          {/if}
        </div>
      {/snippet}
    </SectionView>
  </div>

  {#if access.move}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="touch" onclick={() => (logging = true)}
        ><Icon name="trash" size={16} />{m.inv_log_waste()}</Button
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
