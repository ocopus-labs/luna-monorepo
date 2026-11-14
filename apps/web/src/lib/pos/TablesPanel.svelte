<script lang="ts">
  import { shortOrderNumber, toPresentedError, type PosTable } from '@ocopus/client-core';
  import { Button, ErrorState, Icon, IconButton, Skeleton, TableTile, cn } from '@ocopus/ui';
  import { money } from './money';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';
  import { waitingOrderBadge } from '$lib/tables/waiting-badge';

  /**
   * Tables, in the menu's place (pos-redesign-brief §10). Every table shows:
   * free ones with their seats, occupied ones with the server's running
   * total and how long they've been seated. A free table is picked for the
   * order; an occupied one offers its open order (pay, KOT, add a round).
   * Refetched each time it opens (POS-FR-28).
   */
  interface Props {
    tables: readonly PosTable[] | undefined;
    loading: boolean;
    error: unknown;
    currency: string;
    selectedId: string | null;
    /** Minutes after which seated time reads as a warning (device default until a setting exists). */
    warnAfter: number;
    canPick: boolean;
    canAddRound: boolean;
    canPrintKot: boolean;
    /** False while offline read only (READ-08): payments wait for the server. */
    canPay?: boolean;
    now: number;
    onRetry: () => void;
    onPick: (table: PosTable) => void;
    onPay: (orderId: string) => void;
    onKot: (orderId: string) => void;
    onRound: (table: PosTable) => void;
    onClose: () => void;
  }

  let {
    tables,
    loading,
    error,
    currency,
    selectedId,
    warnAfter,
    canPick,
    canAddRound,
    canPrintKot,
    canPay = true,
    now,
    onRetry,
    onPick,
    onPay,
    onKot,
    onRound,
    onClose,
  }: Props = $props();
  const vertical = $derived(businessVertical());

  const sections = $derived([...new Set((tables ?? []).map((t) => t.section ?? ''))]);
  let section = $state<string | null>(null);
  const shown = $derived(
    (tables ?? []).filter((t) => section === null || (t.section ?? '') === section),
  );
  const free = $derived((tables ?? []).filter((t) => t.status === 'available').length);
  let open = $state<PosTable | null>(null);

  function minutes(t: PosTable): number | null {
    const at = t.session?.startedAt ? Date.parse(t.session.startedAt) : NaN;
    return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 60_000)) : null;
  }
  const elapsed = (n: number | null) =>
    n === null
      ? null
      : n >= 60
        ? m.pos_elapsed_hm({ hours: Math.floor(n / 60), minutes: n % 60 })
        : m.pos_elapsed_m({ minutes: n });
  const status = (t: PosTable) =>
    t.status === 'available'
      ? 'free'
      : t.session
        ? 'occupied'
        : t.status === 'occupied' || t.status === 'reserved'
          ? 'occupied'
          : 'unavailable';

  function tap(t: PosTable) {
    if (t.status === 'available') {
      if (canPick) onPick(t);
      return;
    }
    open = open?.id === t.id ? null : t;
  }
</script>

<div
  class="flex h-full min-h-0 animate-panel-in flex-col bg-background"
  role="region"
  aria-label={m.pos_tables_title()}
>
  <header class="flex shrink-0 flex-col gap-3 border-b px-4 py-3 sm:px-6">
    <div class="flex items-center justify-between gap-3">
      <h2 class="text-[1.0625rem] leading-6 font-semibold text-foreground">
        {m.pos_tables_title()}
        {#if tables}<span class="font-normal text-muted-foreground">
            {m.pos_tables_free_of({ free, total: tables.length })}</span
          >{/if}
      </h2>
      <IconButton label={m.pos_back_to_menu({ vertical })} icon="close" onclick={onClose} />
    </div>
    {#if sections.length > 1}
      <div
        class="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={m.pos_tables_sections()}
      >
        <Button
          variant="outline"
          class={cn(
            'h-12 rounded-full px-4 shadow-none',
            section === null && 'border-transparent bg-accent text-accent-foreground',
          )}
          aria-pressed={section === null}
          onclick={() => (section = null)}
        >
          {m.common_all()}
          <span class="text-xs text-muted-foreground tabular-nums">{tables?.length ?? 0}</span>
        </Button>
        {#each sections as s (s)}
          <Button
            variant="outline"
            class={cn(
              'h-12 rounded-full px-4 shadow-none',
              section === s && 'border-transparent bg-accent text-accent-foreground',
            )}
            aria-pressed={section === s}
            onclick={() => (section = s)}
          >
            {s || m.pos_tables_other_section()}
            <span class="text-xs text-muted-foreground tabular-nums"
              >{(tables ?? []).filter((t) => (t.section ?? '') === s).length}</span
            >
          </Button>
        {/each}
      </div>
    {/if}
    <p class="flex items-center gap-4 text-[0.8125rem] text-muted-foreground">
      <span class="flex items-center gap-1.5"
        ><span class="size-3 rounded-sm border bg-card"></span>{m.pos_tables_legend_free()}</span
      >
      <span class="flex items-center gap-1.5"
        ><span class="size-3 rounded-sm bg-muted"></span>{m.pos_tables_legend_occupied()}</span
      >
    </p>
  </header>

  <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
    <!-- A failed refresh keeps the saved tables on screen (OFF-04b). -->
    {#if error && !tables}
      <ErrorState
        level={3}
        title={m.pos_tables_load_failed()}
        message={toPresentedError(error).message}
        {onRetry}
        class="items-start text-left"
      />
    {:else if loading && !tables}
      <div
        class="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-3 lg:grid-cols-[repeat(auto-fill,minmax(7rem,1fr))]"
        aria-busy="true"
      >
        <span class="sr-only">{m.pos_tables_loading()}</span>
        {#each Array.from({ length: 10 }, (_, i) => i) as i (i)}<Skeleton
            class="h-22 rounded-2xl lg:h-24"
          />{/each}
      </div>
    {:else if tables && tables.length === 0}
      <p class="text-sm text-muted-foreground">
        {m.pos_tables_none()}
      </p>
    {:else}
      <div
        class="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-3 lg:grid-cols-[repeat(auto-fill,minmax(7rem,1fr))]"
      >
        {#each shown as t (t.id)}
          {@const st = status(t)}
          {@const mins = minutes(t)}
          <TableTile
            name={t.name}
            status={st}
            detail={st === 'free'
              ? m.pos_tables_seats({ count: t.capacity })
              : st === 'occupied'
                ? t.session?.totalMinor != null
                  ? money(t.session.totalMinor, currency)
                  : t.status === 'reserved'
                    ? m.pos_tables_reserved()
                    : m.pos_tables_no_open_order()
                : m.pos_tables_unavailable()}
            elapsed={st === 'occupied' ? elapsed(mins) : null}
            warn={mins !== null && mins >= warnAfter}
            call={waitingOrderBadge(t.awaitingApproval)}
            selected={t.id === selectedId || open?.id === t.id}
            onclick={() => tap(t)}
          />
        {/each}
      </div>
    {/if}
  </div>

  {#if open?.session}
    {@const s = open.session}
    <footer
      class="flex shrink-0 animate-rise flex-col gap-3 border-t bg-card px-4 py-3 sm:px-6"
      aria-live="polite"
    >
      <div class="flex items-baseline justify-between gap-3">
        <p class="text-[0.9375rem] font-semibold text-foreground">
          {m.pos_tables_table_order({ table: open.name })}
          <span class="font-mono">{shortOrderNumber(s.orderNumber)}</span>
        </p>
        <p class="text-sm text-muted-foreground tabular-nums">
          {m.pos_items_count({ count: s.itemCount })}{s.totalMinor != null
            ? ` · ${money(s.totalMinor, currency)}`
            : ''}
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button class="h-12 flex-1" disabled={!canPay} onclick={() => onPay(s.orderId)}
          ><Icon name="cash" size={20} />{m.pos_pay()}</Button
        >
        {#if canAddRound}
          <Button variant="outline" class="h-12 flex-1" onclick={() => onRound(open!)}
            ><Icon name="plus" size={20} />{m.pos_add_items()}</Button
          >
        {/if}
        {#if canPrintKot}
          <Button variant="outline" class="h-12" onclick={() => onKot(s.orderId)}
            ><Icon name="kitchen" size={20} />KOT</Button
          >
        {/if}
      </div>
    </footer>
  {/if}
</div>
