<script lang="ts" generics="T">
  import type { Header, Table } from '@tanstack/table-core';
  import { m } from '@ocopus/i18n/messages';
  import Button from '../button/Button.svelte';
  import { DropdownMenu } from '../dropdown-menu';
  import Icon from '../icons/Icon.svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import { cn } from '../utils';
  import FlexRender from './FlexRender.svelte';
  import { columnLabel } from './column-label';

  /**
   * A header cell's content: the sort button (aria-sort is on the `<th>`),
   * an optional column menu (sort, move, pin, group, hide — the keyboard
   * path for reordering, pinning and visibility) and the resize handle.
   */
  interface Props {
    header: Header<T, unknown>;
    table: Table<T>;
    reordering: boolean;
    multiSort: boolean;
  }

  let { header, table, reordering, multiSort }: Props = $props();
  const column = $derived(header.column);
  const label = $derived(columnLabel(column));
  const sorted = $derived(column.getIsSorted());
  const canSort = $derived(column.getCanSort());
  const canPin = $derived(column.getCanPin());
  const canHide = $derived(column.getCanHide());
  const canGroup = $derived(column.getCanGroup());
  const hasMenu = $derived(canPin || canHide || canGroup || reordering);
  const end = $derived(!!column.columnDef.meta?.numeric || column.columnDef.meta?.align === 'end');

  function move(delta: -1 | 1) {
    const order = table.getState().columnOrder.length
      ? [...table.getState().columnOrder]
      : table.getAllLeafColumns().map((c) => c.id);
    const i = order.indexOf(column.id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j]!, order[i]!];
    table.setColumnOrder(order);
  }

  function resizeBy(delta: number) {
    const min = column.columnDef.minSize ?? 60;
    const max = column.columnDef.maxSize ?? 800;
    const next = Math.min(max, Math.max(min, column.getSize() + delta));
    table.setColumnSizing((old) => ({ ...old, [column.id]: next }));
  }
</script>

<div class={cn('flex min-w-0 items-center gap-1', end && 'justify-end')}>
  {#if canSort}
    <Button
      variant="ghost"
      size="sm"
      class={cn(
        '-mx-2 h-10 gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground',
        sorted && 'text-foreground',
      )}
      onclick={column.getToggleSortingHandler()}
      title={multiSort ? m.ui_datatable_multisort_hint() : undefined}
    >
      <FlexRender content={column.columnDef.header} context={header.getContext()} />
      <Icon
        name={sorted === 'asc' ? 'sort-asc' : sorted === 'desc' ? 'sort-desc' : 'chevrons-up-down'}
        size={16}
        class={sorted ? '' : 'opacity-50'}
      />
    </Button>
  {:else}
    <span class="truncate"
      ><FlexRender content={column.columnDef.header} context={header.getContext()} /></span
    >
  {/if}

  {#if hasMenu}
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <IconButton
            {...props}
            icon="more"
            size="sm"
            label={m.ui_datatable_column_options({ label })}
            class="size-7 text-muted-foreground"
          />
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start">
        {#if canSort}
          <DropdownMenu.Item onSelect={() => column.toggleSorting(false, false)}>
            <Icon name="sort-asc" size={16} />
            {m.ui_datatable_sort_asc()}
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => column.toggleSorting(true, false)}>
            <Icon name="sort-desc" size={16} />
            {m.ui_datatable_sort_desc()}
          </DropdownMenu.Item>
          {#if sorted}
            <DropdownMenu.Item onSelect={() => column.clearSorting()}
              >{m.ui_datatable_clear_sort()}</DropdownMenu.Item
            >
          {/if}
          <DropdownMenu.Separator />
        {/if}
        {#if reordering}
          <DropdownMenu.Item onSelect={() => move(-1)}>
            <Icon name="chevron-left" size={16} />
            {m.ui_datatable_move_left()}
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => move(1)}>
            <Icon name="chevron-right" size={16} />
            {m.ui_datatable_move_right()}
          </DropdownMenu.Item>
        {/if}
        {#if canPin}
          {#if column.getIsPinned() !== 'left'}
            <DropdownMenu.Item onSelect={() => column.pin('left')}>
              <Icon name="pin" size={16} />
              {m.ui_datatable_pin_left()}
            </DropdownMenu.Item>
          {/if}
          {#if column.getIsPinned() !== 'right'}
            <DropdownMenu.Item onSelect={() => column.pin('right')}>
              <Icon name="pin" size={16} />
              {m.ui_datatable_pin_right()}
            </DropdownMenu.Item>
          {/if}
          {#if column.getIsPinned()}
            <DropdownMenu.Item onSelect={() => column.pin(false)}
              >{m.ui_datatable_unpin()}</DropdownMenu.Item
            >
          {/if}
        {/if}
        {#if canGroup}
          <DropdownMenu.Item onSelect={() => column.toggleGrouping()}>
            <Icon name="layers" size={16} />
            {column.getIsGrouped()
              ? m.ui_datatable_stop_grouping()
              : m.ui_datatable_group_by({ label })}
          </DropdownMenu.Item>
        {/if}
        {#if canHide}
          <DropdownMenu.Separator />
          <DropdownMenu.Item onSelect={() => column.toggleVisibility(false)}>
            <Icon name="eye-off" size={16} />
            {m.ui_datatable_hide_column()}
          </DropdownMenu.Item>
        {/if}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  {/if}
</div>

{#if column.getCanResize()}
  <!-- A focusable separator (an interactive ARIA widget): drag it, or use the
       arrow keys (Shift = 50 px). -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    role="separator"
    aria-orientation="vertical"
    aria-label={m.ui_datatable_resize({ label })}
    aria-valuenow={column.getSize()}
    aria-valuemin={column.columnDef.minSize ?? 60}
    aria-valuemax={column.columnDef.maxSize ?? 800}
    tabindex="0"
    data-resizing={column.getIsResizing() ? '' : undefined}
    class="absolute top-0 right-0 z-[2] h-full w-2 cursor-col-resize touch-none select-none after:absolute after:inset-y-2 after:right-0.5 after:w-px after:bg-border hover:after:bg-ring focus-visible:outline-2 focus-visible:outline-ring data-[resizing]:after:bg-ring"
    onmousedown={header.getResizeHandler()}
    ontouchstart={header.getResizeHandler()}
    ondblclick={() => column.resetSize()}
    onkeydown={(event) => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        resizeBy((event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 50 : 10));
      }
    }}
  ></div>
{/if}
