<script lang="ts">
  import {
    Button,
    FilterBar,
    Field,
    Icon,
    IconButton,
    Input,
    Popover,
    Select,
  } from '@ocopus/ui';
  import { onMount, type Snippet } from 'svelte';
  import { istDay } from '../months';
  import { presetOf, presetRange, RANGE_PRESETS, type RangePreset } from './date-range';
  import type { AdminList } from './list-state.svelte';

  /**
   * The shared `FilterBar` bound to an admin list's URL state (admin-tables
   * brief; archetypes.md §4): search, the list's facets (a snippet of
   * `Select`s with `aria-label`s), the IST date range, Clear filters, and
   * Refresh at the end. The count and "Updated …" go on the page header's
   * meta line (`listMeta`). The server filters, sorts and pages; everything
   * is in the URL through `list`.
   */
  interface Props {
    list: AdminList;
    /** Accessible name of the search box ("Search businesses"). */
    label: string;
    searchPlaceholder?: string;
    /** What the date range filters ("Created"); omit for no date range. */
    dateLabel?: string;
    filters?: Snippet;
    fetching: boolean;
    onRefresh: () => void;
    /** Extra controls at the end (Export). */
    end?: Snippet;
  }

  let {
    list,
    label,
    searchPlaceholder,
    dateLabel,
    filters: filtersSlot,
    fetching,
    onRefresh,
    end: endSlot,
  }: Props = $props();

  const view = $derived(list.view);

  // ── search, debounced into the URL ──
  let searchText = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const fromUrl = view.search ?? '';
    if (timer === undefined && fromUrl !== searchText.trim()) searchText = fromUrl;
  });
  onMount(() => () => clearTimeout(timer));
  function onSearch(value: string) {
    searchText = value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      list.set({ q: value.trim() || null });
    }, 300);
  }

  function reset() {
    clearTimeout(timer);
    timer = undefined;
    searchText = '';
    list.reset();
  }

  // ── IST date range: presets, or a custom range in a popover ──
  const today = istDay();
  const preset = $derived(presetOf(view.from, view.to));
  let customOpen = $state(false);
  let customFrom = $state('');
  let customTo = $state('');
  const customError = $derived.by(() => {
    if (!customFrom && !customTo) return 'Choose a start or an end date.';
    if (customFrom && customTo && customFrom > customTo)
      return 'The start must be on or before the end.';
    return null;
  });
  const fmtDay = (d: string) =>
    new Date(`${d}T00:00:00+05:30`).toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      timeZone: 'Asia/Kolkata',
    });
  const rangeOptions = $derived(
    RANGE_PRESETS.map((o) =>
      o.value === 'custom' && preset === 'custom'
        ? {
            value: 'custom',
            label: `${view.from ? fmtDay(view.from) : '…'} – ${view.to ? fmtDay(view.to) : '…'}`,
          }
        : { value: o.value, label: o.value === 'any' ? `${dateLabel}: any time` : o.label },
    ),
  );
  function choose(value: string) {
    const p = value as RangePreset;
    if (p === 'custom') {
      customFrom = view.from ?? '';
      customTo = view.to ?? '';
      customOpen = true;
      return;
    }
    const r = presetRange(p);
    list.set({ from: r?.from ?? null, to: r?.to ?? null });
  }
  function apply() {
    if (customError) return;
    customOpen = false;
    list.set({ from: customFrom || null, to: customTo || null });
  }

</script>

<FilterBar>
    {#snippet search()}
      {#if list.spec.search}
        <div class="relative min-w-0 flex-1" role="search">
          <Icon
            name="search"
            size={16}
            class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={searchText}
            placeholder={searchPlaceholder}
            aria-label={label}
            autocomplete="off"
            spellcheck={false}
            class="h-11 pl-9"
            oninput={(e) => onSearch((e.currentTarget as HTMLInputElement).value)}
          />
        </div>
      {/if}
    {/snippet}
    {#snippet filters()}
      {@render filtersSlot?.()}
      {#if dateLabel}
        <Popover.Root bind:open={customOpen}>
          <Popover.Trigger>
            {#snippet child({ props })}
              <span {...props} class="contents">
                <Select
                  options={rangeOptions}
                  value={preset}
                  onValueChange={choose}
                  aria-label="{dateLabel} date"
                  class="w-44"
                />
              </span>
            {/snippet}
          </Popover.Trigger>
          <Popover.Content align="start" sideOffset={6} class="flex w-80 flex-col gap-3 p-4">
            <p class="text-sm font-medium text-foreground">{dateLabel} between</p>
            <div class="grid grid-cols-2 gap-3">
              <Field.Root>
                <Field.Label>From</Field.Label>
                <Input type="date" max={today} bind:value={customFrom} />
              </Field.Root>
              <Field.Root invalid={!!customFrom && !!customTo && !!customError}>
                <Field.Label>To</Field.Label>
                <Input type="date" max={today} bind:value={customTo} />
              </Field.Root>
            </div>
            {#if customFrom || customTo}
              {#if customError}<p class="text-sm text-destructive">{customError}</p>{/if}
            {/if}
            <p class="text-xs text-muted-foreground">India time, both days included.</p>
            <div class="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onclick={() => (customOpen = false)}
                >Cancel</Button
              >
              <Button size="sm" onclick={apply} disabled={!!customError}>Apply</Button>
            </div>
          </Popover.Content>
        </Popover.Root>
      {/if}
      {#if view.activeFilters > 0}
        <Button variant="ghost" size="touch" onclick={reset}
          ><Icon name="close" size={16} /> Clear filters</Button
        >
      {/if}
    {/snippet}
    {#snippet end()}
      {@render endSlot?.()}
      <IconButton
        icon="refresh"
        label={fetching ? 'Refreshing' : 'Refresh'}
        variant="ghost"
        size="md"
        disabled={fetching}
        onclick={onRefresh}
        class={fetching ? '[&_svg]:motion-safe:animate-spin' : ''}
      />
    {/snippet}
</FilterBar>
