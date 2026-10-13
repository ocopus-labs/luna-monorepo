<script lang="ts" module>
  export type TimelineTone = 'pending' | 'confirmed' | 'seated' | 'done' | 'session' | 'cancelled';

  export interface TimelineRow {
    readonly id: string;
    readonly label: string;
    readonly sub?: string;
    /** A section header row: not a lane, no cells. */
    readonly header?: boolean;
  }

  export interface TimelineBar {
    readonly id: string;
    readonly rowId: string;
    /** Minutes since midnight. */
    readonly start: number;
    readonly end: number;
    readonly label: string;
    readonly tone: TimelineTone;
    /** Accessible name and tooltip ("Priya Sharma, 4 guests, 19:00 to 20:30, confirmed"). */
    readonly description: string;
    /** Flagged (an overlap): a destructive outline; the description says why. */
    readonly alert?: boolean;
    /** Not clickable (a seated session drawn for context). */
    readonly passive?: boolean;
  }
</script>

<script lang="ts">
  import { cn } from '../utils';

  /**
   * A one-day timeline by row (tables-brief §5.2; T07): rows down, time
   * across, bars by start and length, a now line, hatched closed ranges.
   * Bars are buttons (`onbar`); empty 15-minute cells create (`oncell`),
   * reachable with a cell cursor: focus the grid, arrows move it, Enter
   * creates. Overlapping bars in one row stack into lanes. The axis and the
   * row labels stay put while the grid scrolls.
   */
  interface Props {
    rows: readonly TimelineRow[];
    bars: readonly TimelineBar[];
    /** Visible range in minutes since midnight. */
    start: number;
    end: number;
    /** Minutes since midnight for "now" (today only). */
    now?: number | null;
    nowLabel?: string;
    closed?: readonly (readonly [number, number])[];
    label: string;
    /** Formats minutes since midnight for the axis and the cursor ("19:30"). */
    format?: (minutes: number) => string;
    onbar?: (id: string) => void;
    oncell?: (rowId: string, minutes: number) => void;
    /** Scroll so this minute sits near the left edge on mount. */
    scrollTo?: number | null;
    class?: string;
  }

  let {
    rows,
    bars,
    start,
    end,
    now = null,
    nowLabel,
    closed = [],
    label,
    format = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`,
    onbar,
    oncell,
    scrollTo = null,
    class: className,
  }: Props = $props();

  const PX = 2; // px per minute: 30 min = 60 px
  const LANE = 44;
  const LABEL_W = 136;
  const width = $derived((end - start) * PX);
  const ticks = $derived.by(() => {
    const out: number[] = [];
    for (let m = Math.ceil(start / 30) * 30; m <= end; m += 30) out.push(m);
    return out;
  });

  /** Per row: bars with a lane index so overlaps stack. */
  const laid = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- derived, rebuilt each time
    const byRow = new Map<string, { bar: TimelineBar; lane: number }[]>();
    for (const row of rows) {
      if (row.header) continue;
      const mine = bars.filter((b) => b.rowId === row.id).sort((a, b) => a.start - b.start);
      const laneEnds: number[] = [];
      const placed = mine.map((bar) => {
        let lane = laneEnds.findIndex((e) => e <= bar.start);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(bar.end);
        } else laneEnds[lane] = bar.end;
        return { bar, lane };
      });
      byRow.set(row.id, placed);
    }
    return byRow;
  });
  const lanes = (rowId: string) => Math.max(1, ...(laid.get(rowId) ?? []).map((p) => p.lane + 1));

  const x = (m: number) => (Math.min(end, Math.max(start, m)) - start) * PX;

  const toneClass: Record<TimelineTone, string> = {
    pending: 'border-[1.5px] border-dashed border-info bg-card text-foreground',
    confirmed: 'border border-info/70 bg-info-soft text-info-soft-foreground',
    seated: 'border-[1.5px] border-primary bg-primary/12 text-foreground',
    done: 'border border-border bg-muted text-muted-foreground',
    session: 'border-[1.5px] border-primary/70 bg-primary/10 text-foreground timeline-tail',
    cancelled: 'border border-border bg-muted text-muted-foreground line-through',
  };

  // ── Cell cursor ──────────────────────────────────────────────────────
  const laneRows = $derived(rows.filter((r) => !r.header));
  let cursor = $state<{ row: number; minute: number } | null>(null);
  let hover = $state<{ rowId: string; minute: number } | null>(null);
  let scroller = $state<HTMLDivElement | null>(null);

  const cellAt = (event: MouseEvent, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const m = start + Math.floor((event.clientX - rect.left) / PX / 15) * 15;
    return Math.min(end - 15, Math.max(start, m));
  };

  function onGridKey(event: KeyboardEvent) {
    if (!oncell || laneRows.length === 0) return;
    const c = cursor ?? { row: 0, minute: Math.max(start, Math.floor((now ?? start) / 15) * 15) };
    const moves: Record<string, () => { row: number; minute: number }> = {
      ArrowUp: () => ({ ...c, row: Math.max(0, c.row - 1) }),
      ArrowDown: () => ({ ...c, row: Math.min(laneRows.length - 1, c.row + 1) }),
      ArrowLeft: () => ({ ...c, minute: Math.max(start, c.minute - 15) }),
      ArrowRight: () => ({ ...c, minute: Math.min(end - 15, c.minute + 15) }),
    };
    if (event.key in moves) {
      event.preventDefault();
      cursor = moves[event.key]!();
      if (scroller) scroller.scrollLeft = Math.max(0, x(cursor.minute) - 160);
    } else if (event.key === 'Enter' && cursor) {
      event.preventDefault();
      const row = laneRows[cursor.row];
      if (row) oncell(row.id, cursor.minute);
    } else if (event.key === 'Escape') {
      cursor = null;
    }
  }

  $effect(() => {
    if (scroller && scrollTo != null) scroller.scrollLeft = Math.max(0, x(scrollTo) - 24);
  });
</script>

<div class={cn('relative flex min-h-0 flex-col overflow-hidden rounded-[20px] border bg-card', className)}>
  <div bind:this={scroller} class="relative min-h-0 flex-1 overflow-auto overscroll-contain">
    <div class="relative" style:width="{width + LABEL_W}px">
      <!-- Axis -->
      <div class="sticky top-0 z-30 flex h-10 border-b bg-card">
        <div class="sticky left-0 z-10 shrink-0 border-r bg-card" style:width="{LABEL_W}px"></div>
        <div class="relative" style:width="{width}px">
          {#each ticks as t (t)}
            <span
              class="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 text-[0.75rem] text-muted-foreground tabular-nums"
              style:left="{x(t)}px">{format(t)}</span
            >
          {/each}
          {#if now != null && now >= start && now <= end}
            <span
              class="absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary px-2 py-0.5 text-[0.6875rem] font-semibold text-primary-foreground tabular-nums"
              style:left="{x(now)}px">{nowLabel ?? format(now)}</span
            >
          {/if}
        </div>
      </div>

      <!-- Rows -->
      <div
        role="grid"
        aria-label={label}
        tabindex={oncell ? 0 : -1}
        class="relative outline-none focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset"
        onkeydown={onGridKey}
      >
        {#each rows as row (row.id)}
          {#if row.header}
            <div role="row" class="flex h-9 border-b bg-muted/40">
              <div
                role="rowheader"
                class="sticky left-0 z-20 flex shrink-0 items-center gap-2 bg-muted/40 px-4 text-[0.75rem] font-semibold tracking-wide text-muted-foreground uppercase backdrop-blur-sm"
                style:width="{LABEL_W}px"
              >
                <span class="truncate">{row.label}</span>
                {#if row.sub}<span class="font-normal normal-case tabular-nums">{row.sub}</span>{/if}
              </div>
              <div style:width="{width}px"></div>
            </div>
          {:else}
            {@const n = lanes(row.id)}
            {@const ri = laneRows.indexOf(row)}
            <div role="row" class="flex border-b last:border-b-0" style:height="{n * LANE + 8}px">
              <div
                role="rowheader"
                class="sticky left-0 z-20 flex shrink-0 flex-col justify-center border-r bg-card px-4"
                style:width="{LABEL_W}px"
              >
                <span class="truncate text-[0.875rem] leading-5 font-medium text-foreground">{row.label}</span>
                {#if row.sub}<span class="truncate text-[0.75rem] leading-4 text-muted-foreground">{row.sub}</span>{/if}
              </div>
              <div
                role="gridcell"
                tabindex="-1"
                aria-label="{row.label}, {format(hover?.rowId === row.id ? hover.minute : start)}"
                class={cn('relative', oncell && 'cursor-copy')}
                style:width="{width}px"
                onmousemove={(e) => oncell && (hover = { rowId: row.id, minute: cellAt(e, e.currentTarget as HTMLElement) })}
                onmouseleave={() => (hover = null)}
                onclick={(e) => {
                  if (!oncell || e.target !== e.currentTarget) return;
                  oncell(row.id, cellAt(e, e.currentTarget as HTMLElement));
                }}
                onkeydown={() => {}}
              >
                {#each ticks as t (t)}
                  <span aria-hidden="true" class="absolute inset-y-0 w-px bg-border/60" style:left="{x(t)}px"></span>
                {/each}
                {#each closed as [a, b], i (i)}
                  <span aria-hidden="true" class="timeline-closed absolute inset-y-0" style:left="{x(a)}px" style:width="{x(b) - x(a)}px"></span>
                {/each}
                {#if hover?.rowId === row.id && oncell}
                  <span
                    aria-hidden="true"
                    class="pointer-events-none absolute top-1 flex h-[calc(100%-8px)] items-center rounded-lg border border-dashed border-primary/60 px-2 text-[0.75rem] font-medium text-primary"
                    style:left="{x(hover.minute)}px"
                    style:width="{60}px">+ {format(hover.minute)}</span
                  >
                {/if}
                {#if cursor && cursor.row === ri}
                  <span
                    aria-hidden="true"
                    class="pointer-events-none absolute top-1 h-[calc(100%-8px)] rounded-lg outline-2 outline-ring"
                    style:left="{x(cursor.minute)}px"
                    style:width="30px"
                  ></span>
                {/if}
                {#each laid.get(row.id) ?? [] as { bar, lane } (bar.id)}
                  <button
                    type="button"
                    title={bar.description}
                    aria-label={bar.description}
                    disabled={bar.passive}
                    tabindex={bar.passive ? -1 : 0}
                    class={cn(
                      'absolute flex items-center overflow-hidden rounded-[10px] px-2.5 text-left text-[0.8125rem] leading-5 font-medium whitespace-nowrap',
                      'outline-offset-2 focus-visible:outline-3 focus-visible:outline-ring',
                      toneClass[bar.tone],
                      bar.alert && 'outline-[1.5px] outline-destructive',
                      bar.passive ? 'cursor-default' : 'cursor-pointer hover:brightness-[0.98]',
                    )}
                    style:left="{x(bar.start) + 1}px"
                    style:width="{Math.max(28, x(bar.end) - x(bar.start) - 2)}px"
                    style:top="{4 + lane * LANE}px"
                    style:height="{LANE - 4}px"
                    onclick={() => !bar.passive && onbar?.(bar.id)}
                  >
                    <span class="truncate">{bar.label}</span>
                  </button>
                {/each}
                {#if now != null && now >= start && now <= end}
                  <span aria-hidden="true" class="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-primary-ink" style:left="{x(now) - 1}px"></span>
                {/if}
              </div>
            </div>
          {/if}
        {/each}
      </div>
    </div>
  </div>
</div>

<style>
  .timeline-closed {
    background-image: repeating-linear-gradient(135deg, var(--color-border) 0 1px, transparent 1px 8px);
    opacity: 0.7;
  }
  :global(.timeline-tail) {
    background-image: linear-gradient(90deg, transparent 60%, color-mix(in oklab, var(--color-primary) 6%, transparent) 60%);
  }
</style>
