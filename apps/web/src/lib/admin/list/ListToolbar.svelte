<script lang="ts">
  import { resultCount } from '@ocopus/client-core';
  import { Button, Field, Icon, Input, Skeleton } from '@ocopus/ui';
  import { onMount, type Snippet } from 'svelte';
  import DateRangeFilter from './DateRangeFilter.svelte';
  import UpdatedStamp from './UpdatedStamp.svelte';
  import type { AdminList } from './list-state.svelte';

  /**
   * The one toolbar every admin table uses (admin-tables brief): search,
   * the table's facets (a snippet of `Field`s), the IST date range and
   * Reset on the first line; the result count, when the rows were read and
   * Refresh on the second. Everything is in the URL through `list`. A list
   * with no search, facets or dates shows only the second line.
   */
  interface Props {
    list: AdminList;
    /** Accessible name of the filter region ("Filter businesses"). */
    label: string;
    searchPlaceholder?: string;
    /** What the date range filters ("Created"); omit for no date range. */
    dateLabel?: string;
    filters?: Snippet;
    /** Rows matching the filters; `null`/`undefined` while unknown. */
    total: number | null | undefined;
    noun: readonly [string, string];
    /** `dataUpdatedAt` of the list query (ms). */
    updatedAt: number;
    fetching: boolean;
    onRefresh: () => void;
    /** Extra facts on the count line ("12 need attention"). */
    meta?: Snippet;
  }

  let {
    list,
    label,
    searchPlaceholder,
    dateLabel,
    filters,
    total,
    noun,
    updatedAt,
    fetching,
    onRefresh,
    meta,
  }: Props = $props();

  const view = $derived(list.view);
  const hasControls = $derived(!!(list.spec.search || filters || dateLabel));

  let search = $state(list.view.search ?? '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Follow back/forward and Reset; a pending debounce wins until it fires.
  $effect(() => {
    const fromUrl = view.search ?? '';
    if (timer === undefined && fromUrl !== search.trim()) search = fromUrl;
  });
  onMount(() => () => clearTimeout(timer));
  function onSearch(value: string) {
    search = value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      list.set({ q: value.trim() || null });
    }, 300);
  }

  function reset() {
    clearTimeout(timer);
    timer = undefined;
    search = '';
    list.reset();
  }
</script>

<div class="flex flex-col gap-3 pb-4">
  {#if hasControls}
    <div class="flex flex-wrap items-end gap-3" role="search" aria-label={label}>
      {#if list.spec.search}
        <Field.Root class="w-full max-w-xs min-w-56 flex-1 sm:flex-none">
          <Field.Label>Search</Field.Label>
          <Input
            type="search"
            value={search}
            placeholder={searchPlaceholder}
            oninput={(e) => onSearch((e.currentTarget as HTMLInputElement).value)}
          />
        </Field.Root>
      {/if}
      {@render filters?.()}
      {#if dateLabel}
        <DateRangeFilter {list} label={dateLabel} />
      {/if}
      {#if view.activeFilters > 0}
        <Button variant="ghost" onclick={reset}><Icon name="close" size={16} /> Reset filters</Button
        >
      {/if}
    </div>
  {/if}

  <div
    class="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b pb-3 text-sm"
  >
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      {#if total === null || total === undefined}
        <Skeleton class="h-4 w-28" />
      {:else}
        <p class="font-medium tabular-nums" aria-live="polite">
          {resultCount(total, noun)}{view.activeFilters > 0 ? ' match' : ''}
        </p>
      {/if}
      {@render meta?.()}
    </div>
    <UpdatedStamp {updatedAt} {fetching} {onRefresh} />
  </div>
</div>
