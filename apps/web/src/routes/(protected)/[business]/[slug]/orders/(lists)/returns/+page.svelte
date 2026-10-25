<script lang="ts">
  import {
    fetchReturns,
    returnsKeys,
    toPresentedError,
    type ReturnSettlement,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    EmptyState,
    ErrorState,
    Icon,
    Input,
    SegmentedControl,
    Skeleton,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { getWorkspace } from '$lib/orders/workspace';
  import { dateTimeLabel } from '$lib/orders/format';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import ReturnSheet from '$lib/returns/ReturnSheet.svelte';
  import {
    SETTLEMENT_FILTERS,
    apiMoney,
    lineName,
    settlementLabel,
    settlementTone,
    shortCreditId,
  } from '$lib/returns/format';

  /**
   * Orders › Returns (ORD-4/5, MANAGER+): the latest returns, newest first,
   * filtered on the server by how they were settled and here by bill,
   * invoice or credit note number. "New return" finds a bill by its invoice
   * number. Each row opens the return.
   */
  const w = getWorkspace();
  const o = $derived(w.page);
  let settlement = $state<ReturnSettlement | 'all'>('all');
  let search = $state('');
  let sheetOpen = $state(false);

  const list = createQuery(() => ({
    queryKey: returnsKeys.list(o.businessId, undefined, settlement === 'all' ? null : settlement),
    queryFn: () =>
      fetchReturns(w.client, o.businessId, undefined, {
        settlement: settlement === 'all' ? null : settlement,
        limit: 100,
      }),
    enabled: o.access.returnsRead,
    staleTime: 0,
  }));

  const rows = $derived.by(() => {
    const q = search.trim().toUpperCase();
    const all = list.data ?? [];
    if (!q) return all;
    return all.filter((r) =>
      [
        r.orderNumber,
        r.invoiceNumber,
        r.id,
        shortCreditId(r.id),
        ...r.refunds.map((x) => x.creditNoteNumber),
        ...r.lines.map((l) => l.name),
      ].some((v) => (v ?? '').toUpperCase().includes(q)),
    );
  });
  const filterLabel = (f: ReturnSettlement | 'all') =>
    f === 'all' ? m.common_all() : settlementLabel(f);
</script>

<svelte:head><title>{m.orders_ret_page_title({ business: o.businessName })}</title></svelte:head>

{#if !o.access.returnsRead}
  <StateNotice
    icon="forbidden"
    title={m.orders_ret_forbidden_title()}
    body={m.orders_ret_forbidden_body()}
  />
{:else}
  <div class="flex flex-col gap-4" data-returns-list>
    <div class="flex flex-wrap items-end justify-between gap-3">
      <SegmentedControl
        aria-label={m.orders_ret_filter()}
        value={settlement}
        onValueChange={(v) => (settlement = v as ReturnSettlement | 'all')}
        options={SETTLEMENT_FILTERS.map((f) => ({ value: f, label: filterLabel(f) }))}
      />
      <div class="flex w-full flex-wrap items-center gap-2 sm:w-auto">
        <div class="relative flex-1 sm:flex-none">
          <Icon
            name="search"
            class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            bind:value={search}
            type="search"
            aria-label={m.orders_ret_search()}
            placeholder={m.orders_ret_search()}
            autocomplete="off"
            class="w-full pl-9 sm:w-64"
          />
        </div>
        {#if o.access.returns}
          <Button size="md" onclick={() => (sheetOpen = true)} data-new-return>
            <Icon name="refund" />{m.orders_ret_new()}
          </Button>
        {/if}
      </div>
    </div>

    {#if list.isPending}
      <div aria-busy="true">
        <span class="sr-only">{m.common_loading()}</span>
        <ul class="flex flex-col divide-y border-y" aria-hidden="true">
          {#each { length: 6 } as _, i (i)}
            <li class="flex min-h-16 items-center justify-between gap-4 px-1 py-3">
              <span class="flex flex-col gap-1.5"
                ><Skeleton class="h-4 w-40" /><Skeleton class="h-3.5 w-56" /></span
              >
              <Skeleton class="h-5 w-20" />
            </li>
          {/each}
        </ul>
      </div>
    {:else if list.isError}
      <ErrorState
        level={2}
        title={m.orders_ret_list_failed()}
        message={toPresentedError(list.error).message}
        onRetry={() => list.refetch()}
      />
    {:else if rows.length === 0}
      <EmptyState
        icon="refund"
        title={search.trim() || settlement !== 'all'
          ? m.orders_ret_empty_filtered()
          : m.orders_ret_empty_title()}
        description={search.trim() || settlement !== 'all' ? undefined : m.orders_ret_empty_body()}
      />
    {:else}
      <ul class="flex flex-col divide-y border-y">
        {#each rows as r (r.id)}
          {@const units = r.lines.reduce((s, l) => s + l.quantity, 0)}
          <li>
            <a
              href="{o.tenant}/orders/returns/{r.id}"
              class="flex min-h-16 items-center justify-between gap-4 px-1 py-3 hover:bg-muted/50"
              data-return-row
            >
              <span class="flex min-w-0 flex-col gap-1">
                <span class="flex flex-wrap items-center gap-2">
                  <span class="font-semibold tracking-tight text-foreground tabular-nums"
                    >{r.invoiceNumber ?? r.orderNumber ?? '—'}</span
                  >
                  <Badge tone={settlementTone(r.settlement)}>{settlementLabel(r.settlement)}</Badge>
                  {#if r.creditBalance && Number(r.creditBalance) > 0}
                    <span class="text-[0.8125rem] text-muted-foreground tabular-nums"
                      >{m.orders_ret_credit_left({
                        amount: apiMoney(r.creditBalance, r.currency),
                      })}</span
                    >
                  {/if}
                </span>
                <span class="truncate text-[0.8125rem] text-muted-foreground">
                  {m.orders_ret_units({ count: units })} · {r.lines
                    .map((l) => lineName(l.name))
                    .join(', ')} · {dateTimeLabel(r.createdAt, o.timezone)}
                </span>
              </span>
              <span
                class="flex shrink-0 items-center gap-1 font-medium text-foreground tabular-nums"
              >
                {apiMoney(r.totalValue, r.currency)}<Icon
                  name="chevron-right"
                  class="size-4 text-muted-foreground"
                />
              </span>
            </a>
          </li>
        {/each}
      </ul>
      {#if (list.data?.length ?? 0) >= 100}
        <p class="text-[0.8125rem] text-muted-foreground">{m.orders_ret_latest_only()}</p>
      {/if}
    {/if}
  </div>

  {#if o.access.returns}
    <ReturnSheet
      bind:open={sheetOpen}
      businessId={o.businessId}
      businessName={o.businessName}
      client={w.client}
      tenant={o.tenant}
      timezone={o.timezone}
      canSell={o.access.tillSale}
      onDone={() => void list.refetch()}
    />
  {/if}
{/if}
