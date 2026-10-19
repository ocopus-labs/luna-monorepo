<script lang="ts" module>
  export interface HeatmapAxisItem {
    /** Stable id ("mon", "h-20"). */
    id: string;
    /** Axis label ("Mon", "20"). */
    label: string;
    /** Long label for the read-out and the table ("Monday", "20:00"). */
    longLabel?: string;
  }

  export interface HeatmapCell {
    /** The cell's basis (a server figure, ≥ 0). */
    value: number;
    /** Preformatted ("34 orders", "₹12,400.00"). */
    display: string;
  }
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import { chartToneClass, type ChartTone } from './tones';

  /**
   * A weekday × hour grid in one sequential tone (analytics-brief §5.2,
   * an11): `chart-n` at eight opacity steps, an explicit muted "none" cell,
   * labelled axes, and a five-step legend with numbers. Plain CSS grid, no
   * chart engine.
   *
   * Keyboard: the grid is one tab stop; arrow keys move between cells,
   * Home/End to the start/end of the row, Ctrl+Home/End to the corners. The
   * focused (or hovered) cell's value shows in a tooltip and is read out
   * ("Fri 20:00 · 34 orders", the cell's name). A visually hidden table
   * carries every value; callers also offer a visible Table view.
   * Values are preformatted server figures; the steps are display geometry
   * against the largest value.
   */
  interface Props {
    /** Accessible name ("Orders by weekday and hour, last 30 days"). */
    label: string;
    rows: readonly HeatmapAxisItem[];
    columns: readonly HeatmapAxisItem[];
    /** `cells[row][column]`. */
    cells: readonly (readonly HeatmapCell[])[];
    tone?: ChartTone;
    /** Word for an empty cell ("No orders"). */
    emptyLabel?: string;
    /** Legend numbers ("12", "₹1.2L"). */
    formatLegend?: (value: number) => string;
    /** Row header of the text equivalent ("Day"). */
    rowLabel?: string;
    class?: string;
  }

  let {
    label,
    rows,
    columns,
    cells,
    tone = 1,
    emptyLabel: emptyLabelProp,
    formatLegend = (v: number) => String(Math.round(v)),
    rowLabel: rowLabelProp,
    class: className,
  }: Props = $props();

  const emptyLabel = $derived(emptyLabelProp ?? m.ui_heatmap_none());
  const rowLabel = $derived(rowLabelProp ?? m.ui_heatmap_day());

  const STEPS = 8;
  const uid = $props.id();

  const max = $derived(cells.reduce((m, row) => row.reduce((n, c) => Math.max(n, c.value), m), 0));
  /** 0 = empty; 1..8 by share of the largest value. */
  const stepOf = (v: number) =>
    v <= 0 || max <= 0 ? 0 : Math.max(1, Math.min(STEPS, Math.ceil((v / max) * STEPS)));
  const opacityOf = (step: number) => 0.24 + ((step - 1) / (STEPS - 1)) * 0.76;

  const legend = $derived(
    max > 0
      ? [0.2, 0.4, 0.6, 0.8, 1].map((k) => ({
          step: Math.max(1, Math.round(k * STEPS)),
          value: formatLegend(k === 1 ? max : max * k),
        }))
      : [],
  );

  // Every 2nd/3rd hour labelled when the grid is wide.
  const labelEvery = $derived(columns.length > 16 ? 3 : columns.length > 9 ? 2 : 1);

  let active = $state<{ r: number; c: number }>({ r: 0, c: 0 });
  let shown = $state<{ r: number; c: number } | null>(null);
  let grid = $state<HTMLDivElement | null>(null);
  let wrap = $state<HTMLDivElement | null>(null);
  let tip = $state<{ left: number; top: number } | null>(null);

  const readout = (r: number, c: number) => {
    const row = rows[r];
    const col = columns[c];
    const cell = cells[r]?.[c];
    if (!row || !col || !cell) return '';
    const what = cell.value > 0 ? cell.display : emptyLabel;
    return `${row.label} ${col.longLabel ?? col.label} · ${what}`;
  };

  function place(r: number, c: number) {
    const el = grid?.querySelector<HTMLElement>(`[data-cell="${r}-${c}"]`);
    if (!el || !wrap) return;
    const a = el.getBoundingClientRect();
    const b = wrap.getBoundingClientRect();
    tip = { left: a.left - b.left + wrap.scrollLeft + a.width / 2, top: a.top - b.top };
  }

  function show(r: number, c: number) {
    shown = { r, c };
    place(r, c);
  }

  function focusCell(r: number, c: number) {
    active = { r, c };
    grid?.querySelector<HTMLElement>(`[data-cell="${r}-${c}"]`)?.focus();
    show(r, c);
  }

  function onKeydown(e: KeyboardEvent) {
    const lastR = rows.length - 1;
    const lastC = columns.length - 1;
    let { r, c } = active;
    switch (e.key) {
      case 'ArrowRight':
        c = Math.min(lastC, c + 1);
        break;
      case 'ArrowLeft':
        c = Math.max(0, c - 1);
        break;
      case 'ArrowDown':
        r = Math.min(lastR, r + 1);
        break;
      case 'ArrowUp':
        r = Math.max(0, r - 1);
        break;
      case 'Home':
        c = 0;
        if (e.ctrlKey) r = 0;
        break;
      case 'End':
        c = lastC;
        if (e.ctrlKey) r = lastR;
        break;
      case 'Escape':
        shown = null;
        return;
      default:
        return;
    }
    e.preventDefault();
    focusCell(r, c);
  }
</script>

<figure class={cn('flex flex-col gap-3', className)} data-heatmap>
  <!-- Cells keep at least 24 px (WCAG 2.5.8); a narrow screen scrolls sideways. -->
  <div class="relative -mt-9 overflow-x-auto pt-9" bind:this={wrap}>
    <div
      bind:this={grid}
      role="grid"
      aria-label={label}
      aria-describedby="{uid}-legend"
      tabindex="-1"
      class="grid gap-[3px]"
      style:grid-template-columns="2.25rem repeat({columns.length}, minmax(1.5rem, 1fr))"
      style:min-width="calc(2.25rem + {columns.length} * (1.5rem + 3px))"
      onkeydown={onKeydown}
      onpointerleave={() => (shown = null)}
      onfocusout={(e) => {
        if (!grid?.contains(e.relatedTarget as Node | null)) shown = null;
      }}
    >
      <div role="row" class="contents">
        <!-- A real grid cell (an sr-only span would leave the grid and shift every column). -->
        <span role="columnheader"><span class="sr-only">{rowLabel}</span></span>
        {#each columns as col, c (col.id)}
          <span
            role="columnheader"
            aria-label={col.longLabel ?? col.label}
            class="truncate pb-1 text-center text-[0.6875rem] leading-4 text-muted-foreground tabular-nums"
          >
            {c % labelEvery === 0 ? col.label : ''}
          </span>
        {/each}
      </div>
      {#each rows as row, r (row.id)}
        <div role="row" class="contents">
          <span
            role="rowheader"
            aria-label={row.longLabel ?? row.label}
            class="flex items-center text-xs text-muted-foreground"
          >
            {row.label}
          </span>
          {#each columns as col, c (col.id)}
            {@const cell = cells[r]?.[c] ?? { value: 0, display: '' }}
            {@const step = stepOf(cell.value)}
            {@const isActive = active.r === r && active.c === c}
            <!-- Keys are handled once, on the grid (roving tabindex). -->
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <span
              role="gridcell"
              tabindex={isActive ? 0 : -1}
              data-cell="{r}-{c}"
              data-step={step}
              aria-label={readout(r, c)}
              class={cn(
                'relative h-7 rounded-[3px] outline-none',
                'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background',
                step === 0 ? 'bg-muted' : chartToneClass(tone),
              )}
              onpointerenter={() => show(r, c)}
              onfocus={() => {
                active = { r, c };
                show(r, c);
              }}
              onclick={() => focusCell(r, c)}
            >
              {#if step > 0}
                <span
                  class="absolute inset-0 rounded-[3px] bg-current"
                  style:opacity={opacityOf(step)}
                  aria-hidden="true"
                ></span>
              {/if}
            </span>
          {/each}
        </div>
      {/each}
    </div>
    {#if shown && tip}
      <div
        class="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md border bg-popover px-2.5 py-1.5 text-xs whitespace-nowrap text-popover-foreground shadow-md"
        style:left="{tip.left}px"
        style:top="{tip.top - 6}px"
        aria-hidden="true"
        data-heatmap-tooltip
      >
        {readout(shown.r, shown.c)}
      </div>
    {/if}
  </div>

  <div
    id="{uid}-legend"
    class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.6875rem] text-muted-foreground"
  >
    <span class="flex items-center gap-1.5">
      <span class="inline-block size-3 rounded-[3px] bg-muted" aria-hidden="true"></span>
      {emptyLabel}
    </span>
    {#if legend.length}
      <span class="flex items-center gap-1" role="group" aria-label={m.ui_heatmap_scale()}>
        {#each legend as l (l.step)}
          <span class="flex flex-col items-center gap-0.5">
            <span
              class={cn('relative inline-block h-3 w-6 rounded-[3px]', chartToneClass(tone))}
              aria-hidden="true"
            >
              <span
                class="absolute inset-0 rounded-[3px] bg-current"
                style:opacity={opacityOf(l.step)}
              ></span>
            </span>
            <span class="tabular-nums">{l.value}</span>
          </span>
        {/each}
      </span>
    {/if}
  </div>

  <figcaption class="sr-only">
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{rowLabel}</th>
          {#each columns as col (col.id)}<th scope="col">{col.longLabel ?? col.label}</th>{/each}
        </tr>
      </thead>
      <tbody>
        {#each rows as row, r (row.id)}
          <tr>
            <th scope="row">{row.longLabel ?? row.label}</th>
            {#each columns as col, c (col.id)}
              {@const cell = cells[r]?.[c]}
              <td>{cell && cell.value > 0 ? cell.display : emptyLabel}</td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  </figcaption>
</figure>
