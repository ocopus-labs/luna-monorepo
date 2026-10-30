<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartTheme } from './engine/theme';
  import { chartToneClass } from './tones';
  import { cleanFlow, flowNote, flowRows, type FlowLink, type FlowNode } from './options/flow';
  import { chordModel, chordOption, MAX_PLACES, placeName } from './options/chord';
  import type { ValueScale } from './options/scale';

  /**
   * Flows both ways between a few places (VIZ-4, ECharts' chord): stock
   * transferred between outlets, staff covering each other's shifts. Use it
   * **rarely**, when the two-way exchange is the point; a table or a
   * `Heatmap` (from × to) is often clearer, and one-way flows are a
   * `SankeyChart`.
   *
   * At most `max` (8) places, one tone each; the rest are one grey "Other".
   * Every place is named in the legend beside the circle with what it sent
   * and received; a ribbon takes the colour of the place it leaves, and its
   * tooltip says both directions. Links that can't be drawn are named under
   * the chart. The table lists every flow; ←/→ read each flow; a tap shows
   * its tooltip. Draws with the `flow` part.
   */
  interface Props {
    label: string;
    description?: string;
    nodes: readonly FlowNode[];
    links: readonly FlowLink[];
    scale?: ValueScale;
    max?: number;
    valueLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }

  let {
    label,
    description,
    nodes,
    links,
    scale,
    max = MAX_PLACES,
    valueLabel,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const parts = [chartParts.chord];
  const flow = $derived(cleanFlow({ nodes, links, scale }));
  const model = $derived(chordModel({ nodes, links, scale, max }));
  const rows = $derived(
    flowRows(flow, (id) => {
      const name = flow.byId.get(id)?.label ?? id;
      return model.folded.has(id) ? m.ui_chart_in_other({ label: name }) : name;
    }),
  );
  const note = $derived(flowNote(flow.byId, flow.leftOut));

  function readout(i: number): string {
    const r = rows[i];
    if (!r) return '';
    return [m.ui_chart_flow_link({ from: r.from, to: r.to }), r.display, r.shareText].join(' · ');
  }

  function option(t: ChartTheme) {
    return chordOption(t, { model, valueLabel });
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-64"
  {loading}
  {error}
  {emptyText}
  empty={rows.length === 0}
  count={rows.length}
  {readout}
  {note}
  class={className}
>
  {#snippet chart()}
    <div class="@container">
      <div class="flex flex-col items-center gap-5 @lg:flex-row @lg:gap-8">
        <div class="aspect-square w-full max-w-72 shrink-0 @lg:w-72">
          <EChart {parts} {option} class="aspect-square w-full" />
        </div>
        <ul
          class="grid w-full max-w-sm min-w-0 gap-2 text-xs text-muted-foreground"
          data-chord-legend
        >
          {#each model.places as p (p.id)}
            <li class="flex min-w-0 items-baseline gap-2">
              <span
                class={cn(
                  'inline-block size-2.5 shrink-0 translate-y-px rounded-[3px] bg-current',
                  p.members ? 'text-muted-foreground/40' : chartToneClass(p.tone),
                )}
              ></span>
              <span class="min-w-0 flex-1 text-pretty break-words">{placeName(p)}</span>
              <span class="shrink-0 tabular-nums">
                {m.ui_chart_flow_out()}
                <span class="font-medium text-foreground">{p.sentDisplay}</span>
              </span>
              <span class="shrink-0 tabular-nums">
                {m.ui_chart_flow_in()}
                <span class="font-medium text-foreground">{p.receivedDisplay}</span>
              </span>
            </li>
          {/each}
        </ul>
      </div>
    </div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}</caption>
      <thead>
        <tr>
          <th scope="col">{m.ui_chart_from()}</th>
          <th scope="col">{m.ui_chart_to()}</th>
          <th scope="col">{valueLabel ?? m.ui_chart_value()}</th>
          <th scope="col">{m.ui_chart_share()}</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as r (r.key)}
          <tr>
            <th scope="row">{r.from}</th>
            <td>{r.to}</td>
            <td>{r.display}</td>
            <td>{r.shareText}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
