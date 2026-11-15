<script lang="ts" module>
  export interface TicketItem {
    id: string;
    quantity: number;
    name: string;
    options: readonly string[];
    /**
     * CQ-20 (R-24): the dish's veg / non-veg mark, as sold (`true` veg,
     * `false` non-veg); absent or null = not marked, nothing drawn.
     */
    veg?: boolean | null;
    note: string | null;
    status: string;
    /** "Queued", "Preparing"… from the domain map; announced, not only drawn. */
    statusLabel: string;
    busy?: boolean;
    /** A tap does something (a forward step exists and the caller may act). */
    actionable?: boolean;
    /** The ⋯ menu has something (Back, Served). */
    hasMenu?: boolean;
  }
  export type TicketSize = 'm' | 'l' | 'xl';
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';
  import ItemStatusGlyph from './ItemStatusGlyph.svelte';
  import VegMark from '../veg-mark/VegMark.svelte';

  /**
   * A kitchen ticket (orders-kds-brief §9.2; refs KDS01, KDS04, KDS07). A
   * card, because a ticket is a discrete thing the kitchen works. The header
   * band carries identity and age: the number, where it goes, elapsed time,
   * and the band tint (muted < 10 min, warning-soft 10–15, destructive-soft
   * after), with the age in words so colour never carries it alone. A solid
   * "LATE" pill appears past the order's own target time; urgent and high
   * priority add a coloured left edge and a word pill.
   *
   * Items are full-width rows (≥ 56 px): a tap steps the item forward
   * (`onstep`), a long press or the row's ⋯ opens `onmenu` (Back, Served).
   * `viewOnly` renders the same ticket with nothing to press (a role that
   * cannot move items, e.g. ACCOUNTANT).
   */
  interface Props {
    number: string;
    place: string;
    elapsed: string;
    /** "12 min" in words for the age line (and screen readers). */
    ageText: string;
    band: 'normal' | 'warning' | 'critical';
    late?: string | null;
    priority?: 'urgent' | 'high' | null;
    source?: string | null;
    /**
     * A chart token index (1–8) for `source`: drawn as a dot and a neutral
     * chip instead of the info badge (an app order: "Swiggy #4521").
     */
    sourceTone?: number | null;
    placedAt?: string | null;
    /** CQ-2: the order's KOT round; 2 and later show a "Round 2" badge. */
    round?: number | null;
    items: readonly TicketItem[];
    size?: TicketSize;
    viewOnly?: boolean;
    selected?: boolean;
    selectedItemId?: string | null;
    /** Pulse the ring once (a new ticket). */
    fresh?: boolean;
    /** "C2D4 · continued" header on an overflow block. */
    continued?: boolean;
    /** Station colour edge as a chart token index (1–8). */
    stationTone?: number | null;
    onstep?: (item: TicketItem) => void;
    onmenu?: (item: TicketItem, anchor: HTMLElement) => void;
    /** A muted line under the items ("Waiting on other stations (2 items)"); omitted when empty. */
    metaText?: string | null;
    meta?: Snippet;
    footer?: Snippet;
    /** Render the footer area (false when the ticket has no action right now). */
    hasFooter?: boolean;
    class?: string;
  }

  let {
    number,
    place,
    elapsed,
    ageText,
    band,
    late = null,
    priority = null,
    source = null,
    sourceTone = null,
    placedAt = null,
    round = null,
    items,
    size = 'm',
    viewOnly = false,
    selected = false,
    selectedItemId = null,
    fresh = false,
    continued = false,
    stationTone = null,
    onstep,
    onmenu,
    metaText = null,
    meta,
    footer,
    hasFooter = true,
    class: className,
  }: Props = $props();

  const T = $derived(
    {
      m: {
        num: 'text-[1.75rem] leading-8',
        time: 'text-xl leading-7',
        place: 'text-[0.9375rem] leading-5',
        qty: 'text-xl leading-7',
        name: 'text-xl leading-[1.625rem]',
        sub: 'text-base leading-[1.375rem]',
      },
      l: {
        num: 'text-[2rem] leading-9',
        time: 'text-2xl leading-8',
        place: 'text-[1.0625rem] leading-6',
        qty: 'text-2xl leading-8',
        name: 'text-2xl leading-[1.875rem]',
        sub: 'text-lg leading-6',
      },
      xl: {
        num: 'text-[2.25rem] leading-10',
        time: 'text-[1.75rem] leading-9',
        place: 'text-lg leading-6',
        qty: 'text-[1.75rem] leading-9',
        name: 'text-[1.75rem] leading-9',
        sub: 'text-xl leading-7',
      },
    }[size],
  );

  const DOT: Record<number, string> = {
    1: 'bg-chart-1',
    2: 'bg-chart-2',
    3: 'bg-chart-3',
    4: 'bg-chart-4',
    5: 'bg-chart-5',
    6: 'bg-chart-6',
    7: 'bg-chart-7',
    8: 'bg-chart-8',
  };
  const EDGE: Record<number, string> = {
    1: 'before:bg-chart-1',
    2: 'before:bg-chart-2',
    3: 'before:bg-chart-3',
    4: 'before:bg-chart-4',
    5: 'before:bg-chart-5',
    6: 'before:bg-chart-6',
    7: 'before:bg-chart-7',
    8: 'before:bg-chart-8',
  };
  const edge = $derived(
    priority === 'urgent'
      ? 'before:bg-destructive'
      : priority === 'high'
        ? 'before:bg-warning'
        : stationTone
          ? (EDGE[stationTone] ?? '')
          : '',
  );

  // Long press opens the menu; the click that follows is swallowed.
  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  let longFired = false;
  function down(item: TicketItem, e: PointerEvent) {
    if (viewOnly || !item.hasMenu || e.button !== 0) return;
    longFired = false;
    const target = e.currentTarget as HTMLElement;
    pressTimer = setTimeout(() => {
      longFired = true;
      onmenu?.(item, target);
    }, 500);
  }
  function up() {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = null;
  }
  function tap(item: TicketItem) {
    if (longFired) {
      longFired = false;
      return;
    }
    if (item.actionable && !item.busy) onstep?.(item);
  }
</script>

<article
  aria-label={late
    ? m.ui_ticket_label_late({ number, place, age: ageText, late })
    : m.ui_ticket_label({ number, place, age: ageText })}
  class={cn(
    'relative flex w-full flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground',
    edge && 'before:absolute before:inset-y-0 before:left-0 before:z-10 before:w-1',
    edge,
    selected && 'outline-3 outline-offset-2 outline-ring',
    fresh && 'animate-ticket-in',
    className,
  )}
>
  <header
    class={cn(
      'flex flex-col gap-1 px-4 pt-3 pb-2.5',
      band === 'normal' && 'bg-muted',
      band === 'warning' && 'bg-warning-soft text-warning-soft-foreground',
      band === 'critical' && 'bg-destructive-soft text-destructive-soft-foreground',
    )}
  >
    <div class="flex items-baseline justify-between gap-3">
      <h3 class={cn('font-bold tracking-tight tabular-nums', T.num)}>
        <span class="sr-only">{m.ui_ticket_order()} </span>{number}{#if continued}<span
            class="ml-2 text-sm font-medium opacity-80">{m.ui_ticket_continued()}</span
          >{/if}
      </h3>
      <span class={cn('font-semibold tabular-nums', T.time)} aria-hidden="true">{elapsed}</span>
    </div>
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span class={cn('min-w-0 truncate font-medium', T.place)}>{place}</span>
      {#if source && sourceTone && DOT[sourceTone]}
        <span
          class="inline-flex h-6 min-w-0 items-center gap-1.5 rounded-full border border-border bg-background px-2 text-xs font-semibold text-foreground"
          data-ticket-source-tone={sourceTone}
          ><span aria-hidden="true" class={cn('size-2 shrink-0 rounded-full', DOT[sourceTone])}
          ></span><span class="truncate">{source}</span></span
        >
      {:else if source}
        <span
          class="inline-flex h-6 items-center rounded-md bg-info-soft px-1.5 text-xs font-semibold text-info-soft-foreground"
          >{source}</span
        >
      {/if}
      {#if round && round > 1}
        <span
          class="inline-flex h-6 items-center rounded-md border border-border bg-background px-1.5 text-xs font-semibold text-foreground tabular-nums"
          data-ticket-round={round}>{m.ui_ticket_round({ round: String(round) })}</span
        >
      {/if}
      {#if priority}
        <span
          class={cn(
            'inline-flex h-6 items-center rounded-md px-1.5 text-xs font-bold tracking-wide uppercase',
            priority === 'urgent'
              ? 'bg-destructive text-destructive-foreground'
              : 'bg-warning text-warning-foreground',
          )}
          >{priority === 'urgent'
            ? m.ui_ticket_priority_urgent()
            : m.ui_ticket_priority_high()}</span
        >
      {/if}
      {#if late}
        <span
          class="ml-auto inline-flex h-6 items-center gap-1 rounded-md bg-destructive px-1.5 text-xs font-bold text-destructive-foreground"
        >
          <Icon name="late" class="size-3.5" />{m.ui_ticket_late()}<span class="sr-only"
            >, {late}</span
          >
        </span>
      {/if}
    </div>
    {#if band !== 'normal' || placedAt}
      <p class="flex items-center gap-1.5 text-[0.8125rem] leading-5 font-medium opacity-90">
        {#if band !== 'normal'}<Icon name="stopwatch" class="size-3.5" />{ageText}{/if}
        {#if band !== 'normal' && placedAt}<span aria-hidden="true">·</span>{/if}
        {#if placedAt}<span>{m.ui_ticket_placed({ time: placedAt })}</span>{/if}
      </p>
    {/if}
  </header>

  <ul class="flex flex-col divide-y">
    {#each items as item (item.id)}
      {@const done = item.status === 'ready' || item.status === 'served'}
      {@const cancelled = item.status === 'cancelled'}
      <li class={cn('relative flex items-stretch', selectedItemId === item.id && 'bg-accent')}>
        <svelte:element
          this={viewOnly || (!item.actionable && !item.hasMenu) ? 'div' : 'button'}
          type={viewOnly || (!item.actionable && !item.hasMenu) ? undefined : 'button'}
          role={undefined}
          class={cn(
            'flex min-h-14 min-w-0 flex-1 items-start gap-3 py-3 pr-2 pl-4 text-left select-none',
            !viewOnly &&
              (item.actionable || item.hasMenu) &&
              'cursor-pointer transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring active:bg-accent',
          )}
          aria-disabled={item.busy ? 'true' : undefined}
          onpointerdown={(e: PointerEvent) => down(item, e)}
          onpointerup={up}
          onpointerleave={up}
          onpointercancel={up}
          oncontextmenu={(e: MouseEvent) => {
            if (!viewOnly && item.hasMenu) {
              e.preventDefault();
              onmenu?.(item, e.currentTarget as HTMLElement);
            }
          }}
          onclick={() => tap(item)}
        >
          <ItemStatusGlyph status={item.status} busy={item.busy} class="mt-0.5" />
          <span
            class={cn(
              'w-7 shrink-0 font-bold tabular-nums',
              T.qty,
              (done || cancelled) && 'text-muted-foreground',
            )}>{item.quantity}</span
          >
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              class={cn(
                'font-semibold break-words',
                T.name,
                done && 'text-muted-foreground',
                cancelled && 'text-muted-foreground line-through',
              )}
              >{#if item.veg != null}<VegMark
                  veg={item.veg}
                  class="mr-1.5 inline-block size-[0.8em] align-[-0.05em]"
                />{/if}{item.name}</span
            >
            {#if item.options.length > 0}
              <span class={cn('text-muted-foreground', T.sub)}>{item.options.join(' · ')}</span>
            {/if}
            {#if item.note}
              <span class={cn('flex items-start gap-1.5 font-medium text-warning', T.sub)}>
                <Icon name="note" class="mt-1 size-4 shrink-0" />{item.note}
              </span>
            {/if}
            <span
              class={cn(
                'text-[0.8125rem] leading-5 font-medium',
                cancelled ? 'text-destructive' : 'sr-only',
              )}>{item.statusLabel}</span
            >
          </span>
        </svelte:element>
        {#if !viewOnly && item.hasMenu}
          <button
            type="button"
            class="flex w-12 shrink-0 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            aria-label={m.ui_ticket_more_for({ item: item.name })}
            onclick={(e) => onmenu?.(item, e.currentTarget)}
          >
            <Icon name="more" class="size-5" />
          </button>
        {/if}
      </li>
    {/each}
  </ul>

  {#if meta}
    <div class="border-t px-4 py-2.5 text-sm leading-5 text-muted-foreground">{@render meta()}</div>
  {:else if metaText}
    <p class="border-t px-4 py-2.5 text-sm leading-5 text-muted-foreground">{metaText}</p>
  {/if}
  {#if footer && hasFooter && !viewOnly}
    <div class="mt-auto border-t p-2">{@render footer()}</div>
  {/if}
</article>
