<script lang="ts">
  import {
    alterationKeys,
    fetchAlterations,
    moveAlteration,
    toPresentedError,
    toSectionState,
    type AlterationListFilters,
    type AlterationTicket,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { ALTERATION_BOARD_COLUMNS, type AlterationBoardColumn } from '@ocopus/domain/browser';
  import { Badge, Button, EmptyState, PageTabs, Select, Skeleton, cn, toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { alterationsPage } from '$lib/alterations/access';
  import AlterationSheet from '$lib/alterations/AlterationSheet.svelte';
  import { alterationStatusLabel, dueChip, nextMove, workLabel } from '$lib/alterations/format';
  import { offlineState } from '$lib/offline/status.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Operations › Alterations (RX-49): the tailoring board. Four columns,
   * Received → In progress → Ready → Collected (the last week's), each card a
   * ticket with its item, customer, tailor and due date. One tap moves a
   * card on; the ticket opens in a sheet (measurements, hand back, slip).
   * Filters (due today, overdue, tailor) live in the URL. On a phone the
   * columns become tabs. No money totals (STAFF use it): a card's charge
   * shows only inside the ticket. Online only.
   */
  let { data }: PageProps = $props();
  const p = $derived(alterationsPage(data));
  const access = $derived(data.alterations);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const params = $derived(page.url.searchParams);

  const due = $derived(
    params.get('due') === 'today' || params.get('due') === 'overdue'
      ? (params.get('due') as 'today' | 'overdue')
      : null,
  );
  const tailor = $derived(params.get('tailor') ?? '');
  const column = $derived(
    (ALTERATION_BOARD_COLUMNS as readonly string[]).includes(params.get('column') ?? '')
      ? (params.get('column') as AlterationBoardColumn)
      : 'received',
  );
  const filters = $derived<AlterationListFilters>({
    ...(due ? { due } : {}),
    ...(tailor ? { tailor } : {}),
  });

  const list = createQuery(() => ({
    queryKey: alterationKeys.list(p?.businessId ?? '', filters),
    queryFn: () => fetchAlterations(client, p!.businessId, filters),
    enabled: !!p && !!access?.read,
    refetchInterval: 30_000,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchAlterations>> | undefined) => prev,
  }));
  const section = $derived(
    toSectionState(list, {
      isEmpty: (d) => d.tickets.length === 0 && !due && !tailor,
    }),
  );

  function href(patch: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(patch)) {
      if (v) url.searchParams.set(k, v);
      else url.searchParams.delete(k);
    }
    return `${url.pathname}${url.search}`;
  }
  function setParam(key: string, value: string | null) {
    void goto(href({ [key]: value }), { replaceState: true, keepFocus: true, noScroll: true });
  }

  const byColumn = (tickets: readonly AlterationTicket[], c: AlterationBoardColumn) =>
    tickets.filter((t) => t.status === c);

  const tailorOptions = $derived([
    { value: '', label: m.orders_alt_tailor_any() },
    ...(list.data?.tailors ?? []).map((t) => ({ value: t.userId, label: t.name || t.userId })),
    { value: 'external', label: m.orders_alt_tailor_external() },
    { value: 'none', label: m.orders_alt_tailor_none() },
  ]);
  const dueTabs = $derived([
    { href: href({ due: null }), label: m.orders_alt_filter_all(), current: !due },
    {
      href: href({ due: 'today' }),
      label: m.orders_alt_filter_today({ count: list.data?.dueToday ?? 0 }),
      current: due === 'today',
    },
    {
      href: href({ due: 'overdue' }),
      label: m.orders_alt_filter_overdue({ count: list.data?.overdue ?? 0 }),
      current: due === 'overdue',
    },
  ]);
  const columnTabs = $derived(
    ALTERATION_BOARD_COLUMNS.map((c) => ({
      href: href({ column: c }),
      label: m.orders_alt_column_count({
        status: alterationStatusLabel(c),
        count: list.data?.counts[c] ?? 0,
      }),
      current: column === c,
    })),
  );

  let sheetOpen = $state(false);
  let ticketId = $state<string | null>(null);
  function openTicket(t: AlterationTicket) {
    ticketId = t.id;
    sheetOpen = true;
  }
  // A link from an order (`?ticket=<id>`) opens that ticket.
  $effect(() => {
    const id = params.get('ticket');
    if (id && id !== ticketId) {
      ticketId = id;
      sheetOpen = true;
    }
  });
  let moving = $state<string | null>(null);
  async function quickMove(t: AlterationTicket) {
    const next = nextMove(t.status);
    if (!next || !p || offlineState.active) return;
    moving = t.id;
    try {
      const updated = await moveAlteration(client, p.businessId, t.id, next.to);
      toast.success(
        m.orders_alt_moved({
          number: updated.number,
          status: alterationStatusLabel(updated.status),
        }),
      );
      void queryClient.invalidateQueries({ queryKey: alterationKeys.all(p.businessId) });
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      moving = null;
    }
  }
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );
</script>

<svelte:head><title>{m.orders_alt_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#snippet card(t: AlterationTicket)}
  {@const chip = t.dueBucket ? dueChip(t) : null}
  {@const next = access?.move && !offlineState.active ? nextMove(t.status) : null}
  <li class="flex flex-col gap-2 py-3" data-alteration-card={t.number}>
    <Button
      variant="ghost"
      class="h-auto w-full flex-col items-start gap-1 rounded-lg px-2 py-2 text-left font-normal whitespace-normal"
      onclick={() => openTicket(t)}
    >
      <span class="flex w-full items-center justify-between gap-2">
        <span class="text-[0.9375rem] font-semibold text-foreground tabular-nums">{t.number}</span>
        {#if chip}<Badge tone={chip.tone}>{chip.label}</Badge>{/if}
      </span>
      <span class="w-full truncate text-sm text-foreground">{t.itemName}</span>
      <span class="w-full truncate text-xs text-muted-foreground"
        >{t.work.map(workLabel).join(', ')}{t.customer ? ` · ${t.customer.name}` : ''}{t.tailor
          ? ` · ${t.tailor.name}`
          : ''}</span
      >
    </Button>
    {#if next}
      <Button
        variant="outline"
        size="sm"
        class="mx-2 self-start"
        loading={moving === t.id}
        onclick={() => quickMove(t)}
        data-alteration-quick>{next.label}</Button
      >
    {/if}
  </li>
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="alterations" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={m.orders_alt_title()}
      body={m.orders_alt_forbidden({ business: p.businessName })}
      href={featureHref}
      action={featureHref ? m.inv_open_features() : undefined}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-6 pb-24 sm:pb-8">
    <header class="flex flex-col gap-1">
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        {m.orders_alt_title()}
      </h1>
      <p class="max-w-2xl text-[0.875rem] leading-6 text-muted-foreground">{m.orders_alt_lead()}</p>
    </header>

    <div class="flex flex-wrap items-end justify-between gap-3">
      <PageTabs tabs={dueTabs} label={m.orders_alt_filter_label()} />
      <Select
        aria-label={`${m.orders_alt_filter_tailor()}: ${tailorOptions.find((o) => o.value === tailor)?.label ?? ''}`}
        value={tailor}
        options={tailorOptions}
        onValueChange={(v) => setParam('tailor', v || null)}
        class="w-full sm:w-56"
      />
    </div>

    <SectionView
      state={section}
      noun={m.orders_alt_title()}
      featureLabel={m.orders_alt_title()}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-3 md:hidden" aria-busy="true">
          <Skeleton class="h-10 w-full" />
          {#each [0, 1, 2] as i (i)}<Skeleton class="h-16 w-full" />{/each}
        </div>
        <div class="hidden gap-6 md:grid md:grid-cols-4" aria-busy="true">
          {#each ALTERATION_BOARD_COLUMNS as c (c)}
            <div class="flex flex-col gap-3">
              <Skeleton class="h-5 w-28" />
              <Skeleton class="h-16 w-full" /><Skeleton class="h-16 w-full" />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          icon="alterations"
          align="start"
          title={m.orders_alt_empty_title()}
          description={m.orders_alt_empty_desc()}
        />
      {/snippet}
      {#snippet data(d)}
        <!-- Phone: one column at a time. -->
        <div class={cn('md:hidden', list.isFetching && 'opacity-70')}>
          <PageTabs tabs={columnTabs} label={m.orders_alt_board_label()} class="border-b" />
          {#if byColumn(d.tickets, column).length === 0}
            <p class="py-8 text-center text-sm text-muted-foreground">
              {m.orders_alt_column_empty()}
            </p>
          {:else}
            <ul class="divide-y">
              {#each byColumn(d.tickets, column) as t (t.id)}{@render card(t)}{/each}
            </ul>
          {/if}
        </div>
        <!-- Tablet and up: the four columns side by side. -->
        <div
          class={cn('hidden gap-6 md:grid md:grid-cols-4', list.isFetching && 'opacity-70')}
          role="region"
          aria-label={m.orders_alt_board_label()}
        >
          {#each ALTERATION_BOARD_COLUMNS as c (c)}
            {@const tickets = byColumn(d.tickets, c)}
            <section
              class="flex min-w-0 flex-col"
              aria-labelledby={`alt-col-${c}`}
              data-alteration-column={c}
            >
              <h2
                id={`alt-col-${c}`}
                class="flex items-baseline justify-between border-b pb-2 text-sm font-semibold text-foreground"
              >
                {alterationStatusLabel(c)}
                <span class="font-normal text-muted-foreground tabular-nums">{d.counts[c]}</span>
              </h2>
              {#if tickets.length === 0}
                <p class="py-6 text-sm text-muted-foreground">{m.orders_alt_column_empty()}</p>
              {:else}
                <ul class="divide-y">
                  {#each tickets as t (t.id)}{@render card(t)}{/each}
                </ul>
              {/if}
            </section>
          {/each}
        </div>
      {/snippet}
    </SectionView>
  </div>

  <AlterationSheet
    bind:open={
      () => sheetOpen,
      (v) => {
        sheetOpen = v;
        // Closed: forget the ticket and drop `?ticket=` so the link opens it again.
        if (!v) {
          ticketId = null;
          if (params.get('ticket')) setParam('ticket', null);
        }
      }
    }
    {client}
    businessId={p.businessId}
    businessName={p.businessName}
    timezone={p.timezone}
    tenant={p.tenant}
    {ticketId}
    {access}
    tailors={list.data?.tailors ?? []}
  />
{/if}
