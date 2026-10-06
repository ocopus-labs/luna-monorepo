<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLTableAttributes } from 'svelte/elements';
  import { cn } from '../utils';
  import { setTableContext } from './context';

  /**
   * A dense data table on the page surface (design brief §5a: rows with
   * hairlines, no box). Numbers align right in tabular figures
   * (`numeric` cells). With `rowNavigation`, interactive body rows form one
   * tab stop: Arrow Up/Down, Home and End move between rows and Enter opens
   * the row's `[data-row-primary]` link or button. Keys pressed inside a
   * row's own controls (a switch, a checkbox) are left alone.
   */
  interface Props extends Omit<HTMLTableAttributes, 'children'> {
    /** Table caption; visually hidden unless `showCaption`. */
    caption?: string;
    showCaption?: boolean;
    /** Accessible name when there is no caption. */
    label?: string;
    rowNavigation?: boolean;
    class?: string;
    tableClass?: string;
    children: Snippet;
  }

  let {
    caption,
    showCaption = false,
    label,
    rowNavigation = false,
    class: className,
    tableClass,
    children,
    ...rest
  }: Props = $props();

  setTableContext({
    get rowNavigation() {
      return rowNavigation;
    },
  });

  let table = $state<HTMLTableElement | null>(null);
  let active: HTMLElement | null = null;

  function rows(): HTMLElement[] {
    return table ? [...table.querySelectorAll<HTMLElement>('tbody tr[data-row]')] : [];
  }

  function sync() {
    const list = rows();
    if (!active || !list.includes(active)) active = list[0] ?? null;
    for (const row of list) row.tabIndex = row === active ? 0 : -1;
  }

  $effect(() => {
    if (!rowNavigation || !table) return;
    sync();
    const observer = new MutationObserver(() => sync());
    observer.observe(table, { childList: true, subtree: true });
    return () => observer.disconnect();
  });

  function focusRow(row: HTMLElement | undefined) {
    if (!row) return;
    active = row;
    sync();
    row.focus();
  }

  function onfocusin(event: FocusEvent) {
    if (!rowNavigation) return;
    const row = (event.target as HTMLElement | null)?.closest<HTMLElement>('tbody tr[data-row]');
    if (row && row !== active) {
      active = row;
      sync();
    }
  }

  function onkeydown(event: KeyboardEvent) {
    if (!rowNavigation) return;
    const target = event.target as HTMLElement;
    if (!target.matches('tbody tr[data-row]')) return;
    const list = rows();
    const index = list.indexOf(target);
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusRow(list[Math.min(index + 1, list.length - 1)]);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusRow(list[Math.max(index - 1, 0)]);
        break;
      case 'Home':
        event.preventDefault();
        focusRow(list[0]);
        break;
      case 'End':
        event.preventDefault();
        focusRow(list[list.length - 1]);
        break;
      case 'Enter': {
        const primary = target.querySelector<HTMLElement>('[data-row-primary]');
        if (primary) {
          event.preventDefault();
          primary.click();
        }
        break;
      }
    }
  }
</script>

<div class={cn('w-full min-w-0 overflow-x-auto', className)}>
  <table
    bind:this={table}
    aria-label={caption ? undefined : label}
    class={cn('w-full border-collapse text-sm', tableClass)}
    {onkeydown}
    {onfocusin}
    {...rest}
  >
    {#if caption}
      <caption class={cn('text-left', showCaption ? 'pb-3 text-sm font-medium' : 'sr-only')}
        >{caption}</caption
      >
    {/if}
    {@render children()}
  </table>
</div>
