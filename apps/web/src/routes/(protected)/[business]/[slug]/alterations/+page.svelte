<script lang="ts">
  import {
    alterationKeys,
    fetchAlterations,
    moveAlteration,
    toPresentedError,
    type AlterationListFilters,
    type AlterationTicket,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { ALTERATION_BOARD_COLUMNS, type AlterationBoardColumn } from '@ocopus/domain/browser';
  import {
    Button,
    DataTable,
    ErrorState,
    PageEmpty,
    PageHeader,
    PageTabs,
    Section,
    SegmentedControl,
    Select,
    Skeleton,
    StatusBadge,
    cn,
    countColumn,
    createDataTable,
    textColumn,
    toast,
    type ColumnDef,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { alterationsPage } from '$lib/alterations/access';
  import AlterationSheet from '$lib/alterations/AlterationSheet.svelte';
  import { alterationStatusLabel, dueChip, nextMove, workLabel } from '$lib/alterations/format';
  import { offlineState } from '$lib/offline/status.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Operations › Alterations (RX-49; UI-4c List): the tailoring board.
   * Received → In progress → Ready → Collected (the last week's), each card
   * a ticket with its item, customer, tailor and due date. One tap moves a
   * card on; the ticket opens in a sheet (measurements, hand back, slip).
   * Filters (due today, overdue, tailor) live in the URL; a filter that
   * would show nothing isn't offered. Under the board, each tailor's open
   * work (`viz-alterations-gantt`: the Gantt slot for VIZ-5, today a
   * table). On a phone the columns become tabs. No money (STAFF use it): a
   * card's charge shows only inside the ticket. Online only.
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
  const d = $derived(list.data ?? null);
  const filtered = $derived(!!due || !!tailor);
  const firstRun = $derived(!!d && d.tickets.length === 0 && !filtered);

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
  function clearFilters() {
    void goto(href({ due: null, tailor: null }), { replaceState: true, keepFocus: true });
  }

  const byColumn = (tickets: readonly AlterationTicket[], c: AlterationBoardColumn) =>
    tickets.filter((t) => t.status === c);

  const tailorOptions = $derived([
    { value: '', label: m.orders_alt_tailor_any() },
    ...(d?.tailors ?? []).map((t) => ({ value: t.userId, label: t.name || t.userId })),
    { value: 'external', label: m.orders_alt_tailor_external() },
    { value: 'none', label: m.orders_alt_tailor_none() },
  ]);
  /** Due filters with their counts; a filter with nothing to show isn't offered. */
  const dueOptions = $derived([
    { value: 'all', label: m.orders_alt_filter_all() },
    ...((d?.dueToday ?? 0) > 0 || due === 'today'
      ? [{ value: 'today', label: m.orders_alt_due_today(), count: d?.dueToday ?? 0 }]
      : []),
    ...((d?.overdue ?? 0) > 0 || due === 'overdue'
      ? [{ value: 'overdue', label: m.orders_alt_due_overdue(), count: d?.overdue ?? 0 }]
      : []),
  ]);
  const columnTabs = $derived(
    ALTERATION_BOARD_COLUMNS.map((c) => ({
      href: href({ column: c }),
      label: m.orders_alt_column_count({
        status: alterationStatusLabel(c),
        count: d?.counts[c] ?? 0,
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

  // ── Each tailor's open work (the VIZ-5 Gantt slot) ─────────────────────
  type Load = {
    id: string;
    name: string;
    received: number;
    inProgress: number;
    ready: number;
    overdue: number;
    next: string | null;
  };
  const loads = $derived.by<Load[]>(() => {
    const map = new Map<string, Load>();
    for (const t of d?.tickets ?? []) {
      if (t.status === 'collected') continue;
      const id = t.tailor?.userId ?? (t.tailor ? `x:${t.tailor.name}` : 'none');
      const name = t.tailor?.name || m.orders_alt_tailor_none();
      const row = map.get(id) ?? {
        id,
        name,
        received: 0,
        inProgress: 0,
        ready: 0,
        overdue: 0,
        next: null,
      };
      if (t.status === 'received') row.received++;
      else if (t.status === 'in_progress') row.inProgress++;
      else if (t.status === 'ready') row.ready++;
      if (t.dueBucket === 'overdue') row.overdue++;
      if (t.status !== 'ready' && (!row.next || t.dueDate < row.next)) row.next = t.dueDate;
      map.set(id, row);
    }
    return [...map.values()].sort((a, b) => b.overdue - a.overdue || a.name.localeCompare(b.name));
  });
  const loadColumns: ColumnDef<Load>[] = [
    textColumn<Load>({
      id: 'name',
      header: m.orders_alt_field_tailor(),
      value: (l) => l.name,
      sub: (l) =>
        l.next ? dueChip({ dueBucket: 'later', dueDate: l.next }).label : null,
      primary: true,
      def: { enableSorting: false, size: 260 },
    }),
    countColumn<Load>({
      id: 'received',
      header: alterationStatusLabel('received'),
      count: (l) => l.received,
      def: { enableSorting: false },
    }),
    countColumn<Load>({
      id: 'inProgress',
      header: alterationStatusLabel('in_progress'),
      count: (l) => l.inProgress,
      def: { enableSorting: false },
    }),
    countColumn<Load>({
      id: 'ready',
      header: alterationStatusLabel('ready'),
      count: (l) => l.ready,
      def: { enableSorting: false },
    }),
    countColumn<Load>({
      id: 'overdue',
      header: m.orders_alt_due_overdue(),
      count: (l) => l.overdue,
      tone: (l) => (l.overdue > 0 ? 'destructive' : 'default'),
      def: { enableSorting: false },
    }),
  ];
  const loadModel = createDataTable<Load>({
    get data() {
      return loads;
    },
    columns: loadColumns,
    getRowId: (l) => l.id,
  });
</script>

<svelte:head><title>{m.orders_alt_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#snippet card(t: AlterationTicket)}
  {@const chip = t.dueBucket ? dueChip(t) : null}
  {@const next = access?.move && !offlineState.active ? nextMove(t.status) : null}
  <li class="flex flex-col gap-1 py-2" data-alteration-card={t.number}>
    <Button
      variant="ghost"
      class="h-auto min-h-14 w-full flex-col items-start gap-1 rounded-lg px-2 py-2 text-left font-normal whitespace-normal"
      onclick={() => openTicket(t)}
    >
      <span class="flex w-full flex-wrap items-center justify-between gap-2">
        <span class="text-[0.9375rem] font-semibold text-foreground tabular-nums">{t.number}</span>
        {#if chip}<StatusBadge
            tone={chip.tone === 'outline' ? 'neutral' : chip.tone}
            label={chip.label}
          />{/if}
      </span>
      <span class="w-full text-sm text-foreground">{t.itemName}</span>
      <span class="w-full text-xs text-muted-foreground"
        >{t.work.map(workLabel).join(', ')}{t.customer ? ` · ${t.customer.name}` : ''}{t.tailor
          ? ` · ${t.tailor.name}`
          : ''}</span
      >
    </Button>
    {#if next}
      <Button
        variant="outline"
        class="mx-2 h-10 self-start"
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
  <div class="flex flex-col gap-8">
    <PageHeader title={m.orders_alt_title()} />
    {#if access.reason === 'feature_disabled' || access.reason === 'feature_unavailable_for_type' || access.reason === 'plan'}
      <PageEmpty
        kind="locked"
        title={m.orders_alt_ui_off_title()}
        description={`${m.orders_alt_ui_does()} ${access.canEnableFeature ? m.orders_alt_ui_off_owner() : m.orders_alt_ui_off_ask()}`}
        action={access.canEnableFeature
          ? {
              label: access.reason === 'plan' ? m.billing_see_plans() : m.inv_open_features(),
              href: `${p.tenant}/settings/${access.reason === 'plan' ? 'billing' : 'features'}`,
            }
          : null}
      />
    {:else}
      <PageEmpty
        kind="restricted"
        title={m.orders_alt_ui_restricted_title()}
        description={m.orders_alt_forbidden({ business: p.businessName })}
      />
    {/if}
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.orders_alt_title()} description={m.orders_alt_lead()}>
      {#snippet meta()}
        {#if d && !firstRun}{m.orders_alt_ui_meta({
            count: (d.counts.received ?? 0) + (d.counts.in_progress ?? 0) + (d.counts.ready ?? 0),
          })}{/if}
      {/snippet}
    </PageHeader>

    {#if list.isError && !d}
      <ErrorState
        level={2}
        title={m.orders_alt_ui_error_title()}
        message={m.orders_alt_ui_error()}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
        class="items-start text-left"
      />
    {:else if firstRun}
      <PageEmpty
        kind="first-run"
        icon="alterations"
        title={m.orders_alt_empty_title()}
        description={m.orders_alt_empty_desc()}
        action={{ label: m.orders_alt_ui_open_till(), href: `${p.tenant}/pos`, icon: 'pos' }}
        secondary={{ label: m.orders_alt_ui_open_orders(), href: `${p.tenant}/orders` }}
      />
    {:else}
      <div class="flex flex-wrap items-center justify-between gap-3">
        {#if dueOptions.length > 1}
          <SegmentedControl
            size="touch"
            aria-label={m.orders_alt_filter_label()}
            value={due ?? 'all'}
            options={dueOptions}
            onValueChange={(v) => setParam('due', v === 'all' ? null : v)}
          />
        {:else}
          <span></span>
        {/if}
        {#if (d?.tailors.length ?? 0) > 0 || tailor}
          <Select
            aria-label={`${m.orders_alt_filter_tailor()}: ${tailorOptions.find((o) => o.value === tailor)?.label ?? ''}`}
            value={tailor}
            options={tailorOptions}
            onValueChange={(v) => setParam('tailor', v || null)}
            class="w-full sm:w-56"
          />
        {/if}
      </div>

      {#if !d}
        <div class="hidden gap-6 md:grid md:grid-cols-4" aria-busy="true">
          <span class="sr-only">{m.orders_alt_ui_loading()}</span>
          {#each ALTERATION_BOARD_COLUMNS as c (c)}
            <div class="flex flex-col gap-3" aria-hidden="true">
              <Skeleton class="h-5 w-28" />
              <Skeleton class="h-16 w-full" /><Skeleton class="h-16 w-full" />
            </div>
          {/each}
        </div>
        <div class="flex flex-col gap-3 md:hidden" aria-hidden="true">
          <Skeleton class="h-10 w-full" />
          {#each [0, 1, 2] as i (i)}<Skeleton class="h-16 w-full" />{/each}
        </div>
      {:else if d.tickets.length === 0}
        <PageEmpty
          kind="filtered"
          title={m.orders_alt_ui_no_match()}
          onClear={clearFilters}
        />
      {:else}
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
                class="flex items-baseline justify-between border-b pb-2 text-[0.9375rem] font-semibold text-foreground"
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

        {#if loads.length > 0}
          <Section
            id="viz-alterations-gantt"
            title={m.orders_alt_ui_workload()}
            description={m.orders_alt_ui_workload_lead()}
          >
            <DataTable
              model={loadModel}
              label={m.orders_alt_ui_workload()}
              status="data"
              stickyFirstColumn
              exportFilename={null}
            />
          </Section>
        {/if}
      {/if}
    {/if}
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
    tailors={d?.tailors ?? []}
  />
{/if}
