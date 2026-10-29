<script lang="ts" module>
  import type {
    GanttKind as GanttKindOf,
    GanttLane as GanttLaneOf,
    GanttTask as GanttTaskOf,
  } from './options/gantt';

  export type GanttKind = GanttKindOf;
  export type GanttLane = GanttLaneOf;
  export type GanttTask = GanttTaskOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartTheme } from './engine/theme';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import { pageTextWidth } from './engine/text-measure';
  import { durationText, ganttModel, spanText } from './options/gantt';
  import { sceneOption } from './options/scene';
  import { validZone } from './options/time';

  /**
   * Who or what is busy when (VIZ-5): staff shifts across a day, salon
   * chairs and their appointments, a tailor's alterations across the week,
   * tables held for bookings. A lane per person or resource, a bar per
   * shift or job.
   *
   * Readable by construction (`options/gantt.ts`): every bar is named,
   * inside it or beside it; when a name would touch the next bar it moves to
   * a new row and **the lane grows**, so overlaps (a double booking) are
   * plain. Times are the **outlet's** (`timeZone`, never the browser's):
   * ticks on its whole hours or midnights, the "now" line in its clock.
   * `kinds` colour the bars (each in the legend); `pending` bars are
   * hatched with `pendingLabel` in the legend. The table lists every bar
   * with its lane, times and length; ←/→ read bar by bar; a tap shows a
   * bar's tooltip. Draws with the `custom` part.
   */
  interface Props {
    label: string;
    description?: string;
    lanes: readonly GanttLane[];
    tasks: readonly GanttTask[];
    kinds?: readonly GanttKind[];
    /** The outlet's IANA timezone (`business.timezone`). */
    timeZone: string;
    /** The window drawn (instants); default the bars' span on whole ticks. */
    range?: { start: number; end: number };
    /** Draw a "now" line here (pass the clock); none when omitted. */
    now?: number;
    pendingLabel?: string;
    /** A bar's tone without a kind. */
    tone?: ChartAccent;
    /** Header of the lanes' column in the table ("Staff", "Chair"). */
    laneLabel?: string;
    onTaskClick?: (id: string) => void;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }

  let {
    label,
    description,
    lanes,
    tasks,
    kinds = [],
    timeZone,
    range,
    now,
    pendingLabel,
    tone = 3,
    laneLabel,
    onTaskClick,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.custom];
  const zone = $derived(validZone(timeZone));
  let width = $state(0);
  const model = $derived(
    ganttModel(
      { lanes, tasks, kinds, timeZone: zone, range, now, nowLabel: m.ui_chart_now(), tone },
      Math.max(320, width || 720),
      pageTextWidth(),
    ),
  );
  const shownKinds = $derived(kinds.filter((k) => model.bars.some((b) => b.task.kind === k.key)));
  // The hatch is always explained: with no kinds, "Confirmed" stands beside "Pending".
  const legend = $derived<ChartLegendItem[]>([
    ...(shownKinds.length
      ? shownKinds.map((k) => ({ key: k.key, label: k.label, colour: toneFill(k.tone) }))
      : [{ key: '__base', label: m.ui_chart_confirmed(), colour: toneFill(tone) }]),
    ...(model.bars.some((b) => b.task.pending)
      ? [
          {
            key: '__pending',
            label: pendingLabel ?? m.ui_chart_pending(),
            colour: 'var(--muted-foreground)',
            mark: 'hatched' as const,
          },
        ]
      : []),
  ]);
  const note = $derived(
    model.leftOut.length ? m.ui_chart_gantt_left_out({ names: model.leftOut.join(', ') }) : null,
  );
  const empty = $derived(model.bars.length === 0);
  const laneName = (i: number) => lanes[i]?.longLabel ?? lanes[i]?.label ?? '';
  const pend = (pending?: boolean) => (pending ? ` (${pendingLabel ?? m.ui_chart_pending()})` : '');

  function readout(i: number): string {
    const b = model.bars[i];
    if (!b) return '';
    return [
      laneName(b.laneIndex),
      `${b.task.label}${pend(b.task.pending)}`,
      spanText(b.task, zone),
      durationText(b.task.end - b.task.start),
    ].join(' · ');
  }

  function option(t: ChartTheme) {
    return sceneOption(t, model.scene);
  }

  function onItemClick(d: unknown) {
    const id = (d as { id?: string } | undefined)?.id;
    if (id && onTaskClick) onTaskClick(id);
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-56"
  {loading}
  {error}
  {emptyText}
  {empty}
  count={model.bars.length}
  {readout}
  {legend}
  {note}
  class={className}
>
  {#snippet chart()}
    <div class="w-full" bind:clientWidth={width}>
      <div style:height="{model.scene.height}px">
        <EChart {parts} {option} {onItemClick} class="h-full w-full" />
      </div>
    </div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{laneLabel ?? m.ui_chart_lane()}</th>
          <th scope="col">{m.ui_chart_item()}</th>
          <th scope="col">{m.ui_chart_time()}</th>
          <th scope="col">{m.ui_chart_duration()}</th>
        </tr>
      </thead>
      <tbody>
        {#each model.bars as b (b.task.id)}
          <tr>
            <td>{laneName(b.laneIndex)}</td>
            <th scope="row">{b.task.label}{pend(b.task.pending)}</th>
            <td>{spanText(b.task, zone)}</td>
            <td>
              {durationText(b.task.end - b.task.start)}{b.task.detail ? ` · ${b.task.detail}` : ''}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
