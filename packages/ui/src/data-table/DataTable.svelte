<script lang="ts" generics="T">
  import type { Cell, Column, Row } from '@tanstack/table-core';
  import {
    Virtualizer,
    elementScroll,
    observeElementOffset,
    observeElementRect,
  } from '@tanstack/virtual-core';
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import Checkbox from '../checkbox/Checkbox.svelte';
  import ErrorState from '../error-state/ErrorState.svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import PageEmpty from '../page/PageEmpty.svelte';
  import Skeleton from '../skeleton/Skeleton.svelte';
  import { Table } from '../table';
  import { cn } from '../utils';
  import {
    EXPAND_COLUMN_ID,
    SELECT_COLUMN_ID,
    type DataTableModel,
  } from './create-data-table.svelte';
  import { ACTIONS_COLUMN_ID } from './columns';
  import DataTableColumnHeader from './DataTableColumnHeader.svelte';
  import DataTablePagination from './DataTablePagination.svelte';
  import DataTableToolbar from './DataTableToolbar.svelte';
  import FlexRender from './FlexRender.svelte';
  import type { DataTableStatus, Density } from './types';

  /**
   * The shared data table (PRD 00 §13.1): our `Table` markup on TanStack
   * table-core state. Every feature is off until the model (`createDataTable`)
   * or a prop turns it on; see `README.md` for how a page opts in.
   *
   * It is a real `<table>` with hairline rows on the page surface, numeric
   * columns right-aligned in tabular figures, roving row focus (arrows,
   * Home/End, PageUp/PageDown, Space selects, Enter opens the row link), and
   * sort, filter and page changes announced politely. It scrolls sideways in
   * its own region, so a wide table never widens the page.
   *
   * v2 (UI-2, archetypes.md §4): one value + one sub-line per cell
   * (`moneyColumn`/`countColumn`/`textColumn`, or `Cell` in a custom cell),
   * quiet zeros, rows with nothing in them folded into one `folded` sentence
   * under the table (`foldRows` + `namesText`), the bulk bar in the
   * toolbar's place (`selectionPlacement="toolbar"`), link items in the row
   * menu, 40 px sort headers, and filtered-empty as one `PageEmpty` line.
   */
  interface SelectionContext<R> {
    count: number;
    ids: string[];
    rows: R[];
    clear: () => void;
  }

  interface Props {
    model: DataTableModel<T>;
    /** Accessible name of the table. */
    label: string;
    /** Section state (the app's `SectionState` status). */
    status?: DataTableStatus;
    errorMessage?: string;
    onRetry?: () => void;
    retrying?: boolean;
    /** Teaching empty state with its one action (no rows, no filters). */
    empty?: Snippet;
    /** Replaces the default "no results" message when filters hide every row. */
    noResults?: Snippet;
    /** Each row links here; the primary column's text becomes the link. */
    /** The row's page; `null` for a row with none (it stays plain text). */
    rowHref?: (row: T) => string | null;
    /** The row's name for row focus and controls (default: the primary column's value). */
    rowLabel?: (row: T) => string;
    /** Expanded detail panel under a row. */
    detail?: Snippet<[Row<T>]>;
    /** Bulk actions, shown in a bar while rows are selected. */
    selectionBar?: Snippet<[SelectionContext<T>]>;
    /** A stacked row for narrow screens (below `sm`): hairline rows, not cards. */
    cardRow?: Snippet<[Row<T>]>;
    /** Extra toolbar content at the end (the page's primary action). */
    toolbarEnd?: Snippet;
    /** Offer "Export CSV" with this file name. */
    exportFilename?: string | null;
    density?: Density;
    /** Keep the header visible while the body scrolls (needs `maxHeight`). */
    stickyHeader?: boolean;
    /** Height of the scroll region, e.g. `'70vh'` (needed for sticky header and virtual rows). */
    maxHeight?: string | null;
    /** Pin the select and primary columns while scrolling sideways (`'mobile'` = below `sm` only). */
    stickyFirstColumn?: boolean | 'mobile';
    /** Render only the rows in view (client lists of hundreds of rows). */
    virtual?: boolean | { estimateRowHeight?: number; overscan?: number };
    /** Skeleton rows while loading. */
    skeletonRows?: number;
    /**
     * Where the bulk bar goes while rows are selected: `floating` (stuck to
     * the bottom of the view, the default) or `toolbar` (it replaces the
     * toolbar row, so it stays where the eye already is: List pages).
     */
    selectionPlacement?: 'floating' | 'toolbar';
    /**
     * Rows left out because they have nothing to show, as one sentence under
     * the table ("Nothing open at 6 outlets: Andheri, Bandra, Colaba and 3
     * more"). Build it with `foldRows` and `namesText`.
     */
    folded?: string | null;
    class?: string;
  }

  let {
    model,
    label,
    status = 'data',
    errorMessage,
    onRetry,
    retrying = false,
    empty,
    noResults,
    rowHref,
    rowLabel,
    detail,
    selectionBar,
    cardRow,
    toolbarEnd,
    exportFilename = null,
    density = 'comfortable',
    stickyHeader = false,
    maxHeight = null,
    stickyFirstColumn = false,
    virtual = false,
    skeletonRows = 8,
    selectionPlacement = 'floating',
    folded = null,
    class: className,
  }: Props = $props();

  const table = $derived(model.table);
  const f = $derived(model.features);
  const fixedLayout = $derived(f.resizing || f.pinning);
  const rows = $derived(table.getRowModel().rows);
  const utility = (id: string) =>
    id === SELECT_COLUMN_ID || id === EXPAND_COLUMN_ID || id === ACTIONS_COLUMN_ID;
  const primaryId = $derived.by(() => {
    const visible = table.getVisibleLeafColumns();
    return (
      visible.find((c) => c.columnDef.meta?.primary)?.id ??
      visible.find((c) => !utility(c.id))?.id ??
      null
    );
  });
  const showToolbar = $derived(
    f.globalFilter ||
      (f.columnFilters && table.getAllLeafColumns().some((c) => c.columnDef.meta?.filter)) ||
      f.columnVisibility ||
      !!exportFilename ||
      !!toolbarEnd,
  );
  const cellHeight = $derived(density === 'compact' ? 'h-10 py-1.5' : 'h-14 py-2.5');

  function nameOf(row: Row<T>): string {
    if (rowLabel) return rowLabel(row.original);
    if (!primaryId) return row.id;
    const value = row.getValue(primaryId);
    return value === null || value === undefined ? row.id : String(value);
  }

  function align(column: Column<T, unknown>): { numeric: boolean; cls: string } {
    const meta = column.columnDef.meta;
    const end = !!meta?.numeric || meta?.align === 'end';
    return {
      numeric: !!meta?.numeric,
      cls: cn(
        end && 'text-right',
        meta?.align === 'center' && 'text-center',
        meta?.hideOnMobile && 'hidden sm:table-cell',
      ),
    };
  }

  // ── Pinned and sticky columns ──────────────────────────────────────────
  // Sticky cells need an opaque fill; on a selected row it is the same tint
  // the row shows (accent at 50 % over the page), mixed so nothing shows through.
  const STICKY_BG =
    'bg-background in-data-[selected]:bg-[color-mix(in_oklab,var(--color-accent)_50%,var(--color-background))]';
  const STICKY_BG_MOBILE =
    'max-sm:bg-background max-sm:in-data-[selected]:bg-[color-mix(in_oklab,var(--color-accent)_50%,var(--color-background))]';
  function pinned(column: Column<T, unknown>, head = false): { style: string; cls: string } {
    const parts: string[] = [];
    if (fixedLayout) parts.push(`width:${column.getSize()}px`);
    const side = column.getIsPinned();
    if (side === 'left') parts.push(`position:sticky;left:${column.getStart('left')}px`);
    if (side === 'right') parts.push(`position:sticky;right:${column.getAfter('right')}px`);
    let cls = side ? cn('z-[1]', STICKY_BG, head && 'z-[3]') : '';
    if (!side && stickyFirstColumn && (column.id === SELECT_COLUMN_ID || column.id === primaryId)) {
      const offset = column.id === primaryId && f.selection ? 44 : 0;
      parts.push(`--sticky-left:${offset}px`);
      cls =
        stickyFirstColumn === 'mobile'
          ? cn('max-sm:sticky max-sm:left-(--sticky-left) max-sm:z-[1]', STICKY_BG_MOBILE)
          : cn('sticky left-(--sticky-left) z-[1]', STICKY_BG);
    }
    return { style: parts.join(';'), cls };
  }

  // ── Virtual rows (spacer rows keep real <table> semantics) ─────────────
  const virtualOn = $derived(virtual !== false);
  const estimate = $derived(
    typeof virtual === 'object' && virtual.estimateRowHeight
      ? virtual.estimateRowHeight
      : density === 'compact'
        ? 40
        : 56,
  );
  let scrollEl = $state<HTMLDivElement | null>(null);
  let version = $state(0);
  // svelte-ignore state_referenced_locally
  const virtualizer = new Virtualizer<HTMLDivElement, HTMLTableRowElement>({
    count: 0,
    getScrollElement: () => scrollEl,
    estimateSize: () => estimate,
    overscan: typeof virtual === 'object' ? (virtual.overscan ?? 8) : 8,
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    onChange: () => version++,
  });
  $effect(() => {
    if (!virtualOn || !scrollEl) return;
    const cleanup = virtualizer._didMount();
    virtualizer._willUpdate();
    return cleanup;
  });
  $effect.pre(() => {
    if (!virtualOn) return;
    virtualizer.setOptions({
      ...virtualizer.options,
      count: rows.length,
      estimateSize: () => estimate,
    });
    virtualizer._willUpdate();
  });
  const windowed = $derived.by(() => {
    void version;
    if (!virtualOn) return { rows, top: 0, bottom: 0, offset: 0 };
    const items = virtualizer.getVirtualItems();
    if (items.length === 0) {
      // Not measured yet (first paint, tests): render a first screenful.
      const n = Math.min(rows.length, 30);
      return { rows: rows.slice(0, n), top: 0, bottom: (rows.length - n) * estimate, offset: 0 };
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    return {
      rows: items.map((i) => rows[i.index]!).filter(Boolean),
      top: first.start,
      bottom: Math.max(0, virtualizer.getTotalSize() - last.end),
      offset: first.index,
    };
  });

  const scrollStyle = $derived(maxHeight ? `max-height:${maxHeight}` : undefined);
  const headerRows = $derived(table.getHeaderGroups());
  const visibleColumns = $derived(table.getVisibleLeafColumns());
  const noRows = $derived(rows.length === 0);
  const headerSticky = $derived(stickyHeader || virtualOn);
</script>

{#snippet cellContent(cell: Cell<T, unknown>, row: Row<T>)}
  {@const id = cell.column.id}
  {#if id === SELECT_COLUMN_ID}
    <Checkbox
      data-row-select
      aria-label={m.ui_datatable_select_row({ name: nameOf(row) })}
      checked={row.getIsSelected()}
      indeterminate={row.getIsSomeSelected()}
      disabled={!row.getCanSelect()}
      onCheckedChange={(on) => row.toggleSelected(on)}
    />
  {:else if id === EXPAND_COLUMN_ID}
    {#if row.getCanExpand() && !row.getIsGrouped()}
      <IconButton
        icon="chevron-right"
        size="sm"
        label={row.getIsExpanded()
          ? m.ui_datatable_collapse_row({ name: nameOf(row) })
          : m.ui_datatable_expand_row({ name: nameOf(row) })}
        aria-expanded={row.getIsExpanded()}
        class={cn('size-10 transition-transform', row.getIsExpanded() && 'rotate-90')}
        onclick={() => row.toggleExpanded()}
      />
    {/if}
  {:else if cell.getIsGrouped()}
    <span class="inline-flex items-center gap-2" style="padding-left:{row.depth * 1.25}rem">
      <IconButton
        icon="chevron-right"
        size="sm"
        label={row.getIsExpanded()
          ? m.ui_datatable_collapse_group({ name: String(cell.getValue()) })
          : m.ui_datatable_expand_group({ name: String(cell.getValue()) })}
        aria-expanded={row.getIsExpanded()}
        class={cn('size-10 transition-transform', row.getIsExpanded() && 'rotate-90')}
        onclick={() => row.toggleExpanded()}
      />
      <span class="font-medium"
        ><FlexRender content={cell.column.columnDef.cell} context={cell.getContext()} /></span
      >
      <span class="text-muted-foreground tabular-nums">({row.subRows.length})</span>
    </span>
  {:else if cell.getIsAggregated()}
    <span class="font-medium">
      <FlexRender
        content={cell.column.columnDef.aggregatedCell ?? cell.column.columnDef.cell}
        context={cell.getContext()}
      />
    </span>
  {:else if cell.getIsPlaceholder()}
    <span aria-hidden="true"></span>
  {:else if rowHref && id === primaryId && !row.getIsGrouped() && rowHref(row.original)}
    <a
      href={rowHref(row.original)}
      data-row-primary
      tabindex="-1"
      class="inline-flex min-h-10 min-w-10 flex-col justify-center font-medium text-foreground underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
      style={row.depth ? `padding-left:${row.depth * 1.25}rem` : undefined}
      ><FlexRender content={cell.column.columnDef.cell} context={cell.getContext()} /></a
    >
  {:else}
    <span style={id === primaryId && row.depth ? `padding-left:${row.depth * 1.25}rem` : undefined}>
      <FlexRender content={cell.column.columnDef.cell} context={cell.getContext()} />
    </span>
  {/if}
{/snippet}

{#snippet header()}
  <Table.Header class={cn(headerSticky && 'sticky top-0 z-[2] bg-background')}>
    {#each headerRows as group (group.id)}
      <tr>
        {#each group.headers as h (h.id)}
          {@const a = align(h.column)}
          {@const pin = pinned(h.column, true)}
          {@const sorted = h.column.getIsSorted()}
          <Table.Head
            numeric={a.numeric}
            colspan={h.colSpan > 1 ? h.colSpan : undefined}
            aria-sort={h.column.getCanSort()
              ? sorted === 'asc'
                ? 'ascending'
                : sorted === 'desc'
                  ? 'descending'
                  : 'none'
              : undefined}
            class={cn(
              'relative',
              a.cls,
              pin.cls,
              headerSticky && 'bg-background',
              h.column.columnDef.meta?.headerClass,
            )}
            style={pin.style || undefined}
          >
            {#if h.isPlaceholder}
              <span></span>
            {:else if h.column.id === SELECT_COLUMN_ID}
              <Checkbox
                aria-label={m.ui_datatable_select_page()}
                checked={table.getIsAllPageRowsSelected()}
                indeterminate={table.getIsSomePageRowsSelected()}
                onCheckedChange={(on) => table.toggleAllPageRowsSelected(on)}
              />
            {:else if h.column.id === EXPAND_COLUMN_ID}
              <span class="sr-only">{m.ui_datatable_expand()}</span>
            {:else if h.column.id === ACTIONS_COLUMN_ID}
              <span class="sr-only">{m.ui_datatable_actions()}</span>
            {:else}
              <DataTableColumnHeader
                header={h}
                {table}
                reordering={f.reordering}
                multiSort={model.multiSort}
              />
            {/if}
          </Table.Head>
        {/each}
      </tr>
    {/each}
  </Table.Header>
{/snippet}

<div class={cn('flex min-w-0 flex-col gap-4', className)} data-data-table>
  {#if f.selection && model.selectedCount > 0 && selectionPlacement === 'toolbar'}
    {@render bulkBar(false)}
  {:else if showToolbar}
    <DataTableToolbar {model} {exportFilename} end={toolbarEnd} />
  {/if}

  <p class="sr-only" aria-live="polite" aria-atomic="true">{model.announcement}</p>

  {#if status === 'loading'}
    <div aria-busy="true">
      <span class="sr-only">{m.ui_datatable_loading({ label })}</span>
      <div class="w-full min-w-0 overflow-x-hidden" aria-hidden="true">
        <table class="w-full border-collapse text-sm">
          <thead class="border-b">
            <tr>
              {#each visibleColumns as column (column.id)}
                <th class={cn('h-10 px-3 first:pl-0 last:pr-0', align(column).cls)}>
                  {#if !utility(column.id)}<Skeleton
                      class={cn('h-3 w-16', align(column).numeric && 'ml-auto w-12')}
                    />{/if}
                </th>
              {/each}
            </tr>
          </thead>
          <tbody>
            {#each Array.from({ length: skeletonRows }, (_, i) => i) as i (i)}
              <tr class="border-b">
                {#each visibleColumns as column, c (column.id)}
                  <td class={cn('px-3 first:pl-0 last:pr-0', cellHeight, align(column).cls)}>
                    {#if column.id === SELECT_COLUMN_ID}
                      <Skeleton class="size-5 rounded-[0.3125rem]" />
                    {:else if column.id === ACTIONS_COLUMN_ID}
                      <Skeleton class="ml-auto size-7 rounded-lg" />
                    {:else if !utility(column.id)}
                      <Skeleton
                        class={cn(
                          'h-3.5',
                          align(column).numeric
                            ? 'ml-auto w-14'
                            : column.id === primaryId
                              ? ['w-44', 'w-36', 'w-52'][(i + c) % 3]
                              : 'w-24',
                        )}
                      />
                    {/if}
                  </td>
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  {:else if status === 'error'}
    <ErrorState
      level={2}
      title={m.ui_datatable_error_title({ label: label.toLowerCase() })}
      message={errorMessage ?? m.ui_datatable_error_message()}
      {onRetry}
      {retrying}
      class="items-start text-left"
    />
  {:else if noRows && model.filtersActive}
    {#if noResults}
      {@render noResults()}
    {:else}
      <div data-no-results>
        <PageEmpty
          kind="filtered"
          level={2}
          title={m.ui_datatable_no_results_title()}
          description={m.ui_datatable_no_results_body()}
          onClear={() => model.resetFilters()}
        />
      </div>
    {/if}
  {:else if status === 'empty' || noRows}
    {@render empty?.()}
  {:else}
    {#if cardRow}
      <ul class="divide-y border-y sm:hidden" aria-label={label}>
        {#each rows as row (row.id)}
          <li class="py-3">{@render cardRow(row)}</li>
        {/each}
      </ul>
    {/if}
    <div class={cn(cardRow && 'hidden sm:block')}>
      <Table.Root
        {label}
        rowNavigation
        bind:scrollRef={scrollEl}
        class={cn(
          // 12 px of room on each side inside the scroll box: a sort button's
          // -8 px margin and its 44 px hit area at the first or last column
          // stay inside it, so the table never scrolls sideways for them (UI-1).
          '-mx-3 w-[calc(100%+1.5rem)] px-3',
          (maxHeight || virtualOn) && 'overflow-y-auto overscroll-contain',
        )}
        {scrollStyle}
        tableClass={cn(fixedLayout && 'table-fixed')}
        aria-rowcount={virtualOn ? rows.length + 1 : undefined}
        aria-busy={retrying || undefined}
      >
        {@render header()}
        <Table.Body>
          {#if windowed.top > 0}
            <tr aria-hidden="true" style="height:{windowed.top}px"
              ><td colspan={visibleColumns.length}></td></tr
            >
          {/if}
          {#each windowed.rows as row, r (row.id)}
            <Table.Row
              interactive
              selected={row.getIsSelected()}
              aria-label={nameOf(row)}
              aria-rowindex={virtualOn ? windowed.offset + r + 2 : undefined}
              data-depth={row.depth || undefined}
            >
              {#each row.getVisibleCells() as cell (cell.id)}
                {@const a = align(cell.column)}
                {@const pin = pinned(cell.column)}
                <Table.Cell
                  numeric={a.numeric}
                  class={cn(cellHeight, a.cls, pin.cls, cell.column.columnDef.meta?.cellClass)}
                  style={pin.style || undefined}
                >
                  {@render cellContent(cell, row)}
                </Table.Cell>
              {/each}
            </Table.Row>
            {#if detail && row.getIsExpanded() && !row.getIsGrouped() && row.subRows.length === 0}
              <tr class="border-b bg-muted/30" data-row-detail>
                <td colspan={visibleColumns.length} class="px-3 py-4 first:pl-0">
                  {@render detail(row)}
                </td>
              </tr>
            {/if}
          {/each}
          {#if windowed.bottom > 0}
            <tr aria-hidden="true" style="height:{windowed.bottom}px"
              ><td colspan={visibleColumns.length}></td></tr
            >
          {/if}
        </Table.Body>
      </Table.Root>
    </div>
  {/if}

  {#if folded && status === 'data' && !noRows}
    <p class="-mt-1 text-xs leading-[1.125rem] text-pretty text-muted-foreground" data-folded>
      {folded}
    </p>
  {/if}

  {#if f.pagination && status === 'data' && !noRows}
    <DataTablePagination {model} />
  {/if}

  {#if f.selection && model.selectedCount > 0 && selectionPlacement === 'floating'}
    {@render bulkBar(true)}
  {/if}
</div>

{#snippet bulkBar(floating: boolean)}
  <div
    class={cn(
      'flex flex-wrap items-center gap-2 rounded-xl',
      floating
        ? 'sticky bottom-[calc(var(--shell-bottom-inset,0px)+1rem)] z-20 border bg-card p-2 pl-4 shadow-lg'
        : 'min-h-11 bg-accent px-3 py-1 text-accent-foreground',
    )}
    role="region"
    aria-label={m.ui_datatable_selected_rows()}
    data-selection-bar
  >
    <p class="mr-auto text-sm font-medium tabular-nums" aria-live="polite">
      {m.ui_datatable_selected_count({ count: model.selectedCount })}
    </p>
    {#if model.canSelectAllMatching && model.selectedCount < model.total}
      <Button variant="ghost" size="sm" onclick={() => model.selectAllMatching()}>
        {m.ui_datatable_select_all_count({ count: model.total })}
      </Button>
    {/if}
    {@render selectionBar?.({
      count: model.selectedCount,
      ids: model.selectedIds,
      rows: model.selectedRows,
      clear: () => model.clearSelection(),
    })}
    <Button variant="ghost" size="sm" onclick={() => model.clearSelection()}
      >{m.common_clear()}</Button
    >
  </div>
{/snippet}
