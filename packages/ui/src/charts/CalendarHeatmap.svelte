<script lang="ts" module>
  import type {
    CalendarDay as CalendarDayOf,
    CalendarLayout as CalendarLayoutOf,
  } from './options/calendar';

  export type CalendarDay = CalendarDayOf;
  export type CalendarLayout = CalendarLayoutOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import ScaleLegend, { type ScaleLegendState } from './ScaleLegend.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartTheme } from './engine/theme';
  import type { ChartAccent } from './engine/theme-kit';
  import { pageTextWidth } from './engine/text-measure';
  import { leftOutNote } from './legend';
  import { calendarModel, calendarSteps } from './options/calendar';
  import { scaleText } from './options/parts';
  import type { ValueScale } from './options/scale';
  import { sceneOption } from './options/scene';
  import { dayInZone, dayText, validZone } from './options/time';

  /**
   * A figure per business day as a calendar (VIZ-5): sales by day across
   * the year (`weeks`, the GitHub view), or this month as a wall calendar
   * with each day's figure (`month`). Use it to see **which days** were
   * strong or quiet (festivals, weekly offs, a slow Tuesday); for the trend
   * use `TrendChart`, for weekday × hour the markup `Heatmap`.
   *
   * Days are the **outlet's** (`currency-and-time`): pass day keys from the
   * server (`dateOnlyKeyInTz`) and the outlet's `timeZone`; "today" is the
   * outlet's today, and days after it are hatched ("not yet"). Never the
   * browser's zone. A closed day is a dashed outline, a day without a
   * figure grey; each is named in the scale. The table lists every day; ←/→
   * read day by day, ↑/↓ a week; a tap shows the day's tooltip. Draws with
   * the `custom` part.
   */
  interface Props {
    label: string;
    description?: string;
    days: readonly CalendarDay[];
    /** The outlet's IANA timezone (`business.timezone`). */
    timeZone: string;
    from?: string;
    to?: string;
    layout?: CalendarLayout;
    /** 1 = weeks start on Monday (default), 0 = Sunday. */
    weekStart?: 0 | 1;
    /** What a day's figure is ("Net sales"). */
    valueLabel?: string;
    /** How the scale's top figure reads. */
    scale?: ValueScale;
    tone?: ChartAccent;
    futureLabel?: string;
    closedLabel?: string;
    noneLabel?: string;
    /** A day key to ring. */
    selected?: string | null;
    /** A tap on a day (its key); the table's days are the keyboard path. */
    onDayClick?: (date: string) => void;
    /** "Now" for tests and stories (ms); default the clock. */
    now?: number;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }

  let {
    label,
    description,
    days,
    timeZone,
    from,
    to,
    layout = 'weeks',
    weekStart = 1,
    valueLabel,
    scale,
    tone = 3,
    futureLabel,
    closedLabel,
    noneLabel,
    selected = null,
    onDayClick,
    now,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.custom];
  const words = $derived({
    future: futureLabel ?? m.ui_chart_not_yet(),
    closed: closedLabel ?? m.ui_chart_closed(),
    none: noneLabel ?? m.ui_chart_no_data(),
  });
  const valueWord = $derived(valueLabel ?? m.ui_chart_value());
  const today = $derived(dayInZone(now ?? Date.now(), validZone(timeZone)));
  let width = $state(0);
  const model = $derived(
    calendarModel(
      { days, from, to, today, weekStart, layout, tone, words, valueLabel: valueWord, selected },
      width || 720,
      pageTextWidth(),
    ),
  );
  const fmt = $derived(scaleText(scale));
  const states = $derived<ScaleLegendState[]>([
    ...(model.shows.none
      ? [{ key: 'none', label: words.none, fill: { kind: 'muted' } } as const]
      : []),
    ...(model.shows.closed
      ? [{ key: 'closed', label: words.closed, fill: { kind: 'outline' } } as const]
      : []),
    ...(model.shows.future
      ? [{ key: 'future', label: words.future, fill: { kind: 'hatch', tone: 'border' } } as const]
      : []),
  ]);
  const note = $derived(leftOutNote(model.leftOut.map((label) => ({ label }))));
  const empty = $derived(model.cells.length === 0);

  function readout(i: number): string {
    const c = model.cells[i];
    return c ? `${dayText(c.n)} · ${c.text}` : '';
  }

  function option(t: ChartTheme) {
    return sceneOption(t, model.scene);
  }

  function onItemClick(d: unknown) {
    const id = (d as { id?: string } | undefined)?.id;
    if (id && onDayClick && /^\d{4}-/.test(id)) onDayClick(id);
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-40"
  {loading}
  {error}
  {emptyText}
  {empty}
  count={model.cells.length}
  stride={7}
  {readout}
  {note}
  class={className}
>
  {#snippet colourScale()}
    <ScaleLegend
      title={valueWord}
      steps={model.max > 0 ? calendarSteps(tone) : []}
      low={fmt(0)}
      high={fmt(model.max)}
      {states}
    />
  {/snippet}
  {#snippet chart()}
    <div class="w-full overflow-x-auto" bind:clientWidth={width}>
      <div style:width="{model.scene.width}px" style:height="{model.scene.height}px">
        <EChart {parts} {option} {onItemClick} class="h-full w-full" />
      </div>
    </div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{m.ui_chart_day()}</th>
          <th scope="col">{valueWord}</th>
        </tr>
      </thead>
      <tbody>
        {#each model.cells as c (c.n)}
          <tr>
            <th scope="row">{dayText(c.n)}</th>
            <td>{c.text}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
