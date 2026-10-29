<script lang="ts" module>
  import type { FlowLink as FlowLinkOf, FlowNode as FlowNodeOf } from './options/flow';
  import type { LinkColour as LinkColourOf } from './options/sankey';

  export type FlowNode = FlowNodeOf;
  export type FlowLink = FlowLinkOf;
  export type LinkColour = LinkColourOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { cleanFlow, flowNote, flowRows } from './options/flow';
  import type { ValueScale } from './options/scale';
  import { MAX_PER_COLUMN, sankeyModel, sankeyOption } from './options/sankey';

  /**
   * Flows from one set of things to the next (VIZ-4): sales channel →
   * payment mode, HQ store → outlets, menu section → station. Use it when
   * the question is "where did it go"; for parts of one total use
   * `DonutChart`, for one flow over time `AreaChart`.
   *
   * Every node is named beside it (the first column on the left, the rest
   * on the right), with its figure when it is tall enough. A node too thin
   * for its name at this box size, and every node past `maxPerColumn` (12),
   * goes into its column's grey "Other" (named in its tooltip; the table
   * names each). Flows take the colour of where they start
   * (`linkColour="source"`) or end (`"target"`); `pending` flows are hatched,
   * with a legend entry. A link without a figure, to an unknown node, or one
   * that would loop back is not drawn and is named under the chart. The
   * table lists every flow with its share of where it started; ←/→ read
   * each flow; a tap shows its tooltip. Draws with the `flow` part.
   */
  interface Props {
    label: string;
    description?: string;
    nodes: readonly FlowNode[];
    links: readonly FlowLink[];
    scale?: ValueScale;
    /** Which end gives a flow its colour (default `source`). */
    linkColour?: LinkColour;
    maxPerColumn?: number;
    /** Column name of the figure ("Collected"). */
    valueLabel?: string;
    /** Legend words for hatched flows (default "Pending"; "In transit"). */
    pendingLabel?: string;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    height?: string;
    class?: string;
  }

  let {
    label,
    description,
    nodes,
    links,
    scale,
    linkColour = 'source',
    maxPerColumn = MAX_PER_COLUMN,
    valueLabel,
    pendingLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-80',
    class: className,
  }: Props = $props();

  const parts = [chartParts.sankey];
  const flow = $derived(cleanFlow({ nodes, links, scale, acyclic: true }));
  // The table and read-out never depend on the box: every flow, by its own ends.
  const rows = $derived(flowRows(flow));
  const note = $derived(flowNote(flow.byId, flow.leftOut));
  const legend = $derived<ChartLegendItem[]>(
    flow.links.some((l) => l.pending)
      ? [
          {
            key: 'settled',
            label: valueLabel ?? m.ui_chart_value(),
            colour: 'var(--muted-foreground)',
          },
          {
            key: 'pending',
            label: pendingLabel ?? m.ui_chart_pending(),
            colour: 'var(--muted-foreground)',
            mark: 'hatched',
          },
        ]
      : [],
  );

  function readout(i: number): string {
    const r = rows[i];
    if (!r) return '';
    const name = m.ui_chart_flow_link({ from: r.from, to: r.to });
    return [
      name,
      r.pending ? `${r.display} (${pendingLabel ?? m.ui_chart_pending()})` : r.display,
      r.shareText,
    ].join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    const model = sankeyModel({ nodes, links, scale, maxPerColumn, linkColour, size });
    return sankeyOption(t, { model, linkColour, scale, valueLabel }, size);
  }
</script>

<ChartFrame
  {label}
  {description}
  {height}
  {loading}
  {error}
  {emptyText}
  empty={rows.length === 0}
  count={rows.length}
  {readout}
  {legend}
  {note}
  class={className}
>
  {#snippet chart()}<EChart {parts} {option} class="{height} w-full" />{/snippet}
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
            <td
              >{r.pending
                ? `${r.display} (${pendingLabel ?? m.ui_chart_pending()})`
                : r.display}</td
            >
            <td>{r.shareText}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
