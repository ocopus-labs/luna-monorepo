<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    suitableTables,
    unsuitableText,
    type SeatingPurpose,
    type TableView,
  } from '@ocopus/client-core';
  import { Button, ErrorState, Sheet, Skeleton, Switch, TableTile, Field } from '@ocopus/ui';

  /**
   * Pick a table for a party (TBL-FR-26, -36; brief §5.5): the suitable
   * tables first as tiles, the booking's own table preselected, and "Show
   * all tables" to override with the reason for each unsuitable one. The
   * sheet stays open on failure with the server's message.
   */
  interface Props {
    open: boolean;
    title: string;
    /** "Priya Sharma · 4 guests". */
    subtitle: string;
    partySize: number;
    purpose: SeatingPurpose;
    tables: readonly TableView[] | undefined;
    loading: boolean;
    error: unknown;
    preselect?: string | null;
    busy?: boolean;
    failure?: string | null;
    actionLabel?: (tableName: string) => string;
    onRetry: () => void;
    onPick: (table: TableView) => void;
  }

  let {
    open = $bindable(false),
    title,
    subtitle,
    partySize,
    purpose,
    tables,
    loading,
    error,
    preselect = null,
    busy = false,
    failure = null,
    actionLabel = (n) => m.tables_seat_at({ table: n }),
    onRetry,
    onPick,
  }: Props = $props();

  let showAll = $state(false);
  let picked = $state<string | null>(null);
  $effect(() => {
    if (open) {
      picked = preselect;
      showAll = false;
    }
  });

  const fits = $derived(suitableTables(tables ?? [], partySize, purpose));
  const shown = $derived(
    showAll
      ? fits.filter((f) => f.reason !== 'busy' && f.reason !== 'out')
      : fits.filter((f) => f.fits),
  );
  const choice = $derived(fits.find((f) => f.table.id === picked) ?? null);
  const sections = $derived([...new Set(shown.map((f) => f.table.section))]);
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0">
    <Sheet.Header class="border-b px-6 pt-6 pb-4">
      <Sheet.Title>{title}</Sheet.Title>
      <Sheet.Description>{subtitle}</Sheet.Description>
    </Sheet.Header>
    <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
      {#if loading}
        <div class="grid grid-cols-3 gap-3">
          {#each [0, 1, 2, 3, 4, 5] as i (i)}<Skeleton class="h-24 rounded-2xl" />{/each}
        </div>
      {:else if error}
        <ErrorState
          level={3}
          title={m.tables_load_tables_failed()}
          message={m.tables_check_connection()}
          {onRetry}
          class="items-start text-left"
        />
      {:else}
        {#if shown.length === 0}
          <p class="text-sm text-muted-foreground">
            {showAll
              ? m.tables_no_free_fits({ count: String(partySize) })
              : m.tables_no_free_fits_hint({ count: String(partySize) })}
          </p>
        {/if}
        {#each sections as section (section)}
          <div class="flex flex-col gap-2.5">
            {#if sections.length > 1}<p class="text-[0.8125rem] font-medium text-muted-foreground">
                {section}
              </p>{/if}
            <div
              class="grid grid-cols-3 gap-3"
              role="group"
              aria-label={m.tables_section_tables({ section })}
            >
              {#each shown.filter((f) => f.table.section === section) as f (f.table.id)}
                <TableTile
                  name={f.table.name}
                  status={f.table.status === 'reserved'
                    ? 'reserved'
                    : f.fits
                      ? 'free'
                      : 'unavailable'}
                  selectable
                  detail={m.tables_desc_seats({ capacity: String(f.table.capacity) })}
                  note={f.table.status === 'reserved' ? m.tables_status_reserved() : null}
                  selected={picked === f.table.id}
                  onclick={() => (picked = f.table.id)}
                />
              {/each}
            </div>
          </div>
        {/each}
        {#if choice && !choice.fits}
          <p class="text-[0.8125rem] font-medium text-warning-soft-foreground">
            {unsuitableText(choice, partySize)}.
          </p>
        {/if}
        <Field.Root orientation="horizontal" class="items-center justify-between border-t pt-4">
          <Field.Label>{m.tables_show_all()}</Field.Label>
          <Switch bind:checked={showAll} />
        </Field.Root>
      {/if}
      {#if failure}
        <p role="alert" class="text-[0.8125rem] text-destructive">{failure}</p>
      {/if}
    </div>
    <div class="flex gap-2 border-t px-6 py-4">
      <Button variant="outline" size="touch" class="flex-1" onclick={() => (open = false)}
        >{m.common_cancel()}</Button
      >
      <Button
        size="touch"
        class="flex-1"
        disabled={!choice || busy}
        aria-busy={busy}
        onclick={() => choice && onPick(choice.table)}
      >
        {busy
          ? m.tables_seating()
          : choice
            ? actionLabel(choice.table.name)
            : m.tables_pick_table()}
      </Button>
    </div>
  </Sheet.Content>
</Sheet.Root>
