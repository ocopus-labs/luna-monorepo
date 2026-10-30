<script lang="ts" module>
  import type {
    NetworkGroup as NetworkGroupOf,
    NetworkLayout as NetworkLayoutOf,
    NetworkNode as NetworkNodeOf,
  } from './options/network';

  export type NetworkNode = NetworkNodeOf;
  export type NetworkGroup = NetworkGroupOf;
  export type NetworkLayout = NetworkLayoutOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import EChart from './engine/EChart.svelte';
  import { chartParts } from './engine/chart-parts';
  import type { ChartSize, ChartTheme } from './engine/theme';
  import { chartToneVar, type ChartTone } from './tones';
  import { flowNote, type FlowLink } from './options/flow';
  import type { ValueScale } from './options/scale';
  import { MAX_NODES, neighbours, networkModel, networkOption } from './options/network';

  /**
   * Things linked by how often they go together (VIZ-4): dishes ordered in
   * the same bill, items bought together, outlets sharing staff. Links are
   * undirected. Use it only when the question is "what goes with what" and a
   * ranked list of pairs won't do; for flows with a direction use
   * `SankeyChart`.
   *
   * `circular` (default) puts the nodes on a circle in group order, names
   * along the radius; `force` uses our own deterministic spring layout (the
   * same picture every time). Either way every node is named beside its dot,
   * and the smallest nodes fold into a grey "Other" until no two names touch
   * (at most `max`, 24). A dot is area-true to its figure and coloured by
   * its group (named in the legend); a link's width follows its figure. The
   * table lists every node with what it links to; ←/→ read each node; a tap
   * lights a node and its neighbours. Draws with the `flow` part.
   */
  interface Props {
    label: string;
    description?: string;
    nodes: readonly NetworkNode[];
    links: readonly FlowLink[];
    groups?: readonly NetworkGroup[];
    layout?: NetworkLayout;
    scale?: ValueScale;
    max?: number;
    valueLabel?: string;
    itemLabel?: string;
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
    groups = [],
    layout = 'circular',
    scale,
    max = MAX_NODES,
    valueLabel,
    itemLabel,
    loading = false,
    error = null,
    emptyText,
    height = 'h-96',
    class: className,
  }: Props = $props();

  const parts = [chartParts.graph];
  // The table reads the unfolded graph: every node, whatever fits the box.
  const full = $derived(
    networkModel({ nodes, links, groups, scale, max: Number.MAX_SAFE_INTEGER }),
  );
  const note = $derived(flowNote(full.flow.byId, full.flow.leftOut));
  const groupOf = (id: string | undefined) => groups.find((g) => g.id === id)?.label ?? '';
  const legend = $derived<ChartLegendItem[]>(
    groups.length > 1
      ? groups.map((g, i) => ({
          key: g.id,
          label: g.label,
          colour: chartToneVar(g.tone ?? (((i % 8) + 1) as ChartTone)),
          mark: 'dot' as const,
        }))
      : [],
  );
  const linkedText = (id: string) =>
    neighbours(full, id)
      .map((x) => `${x.label} ${x.display}`)
      .join(', ');

  function readout(i: number): string {
    const n = full.nodes[i];
    if (!n) return '';
    const near = linkedText(n.id);
    return [n.label, n.display, near ? m.ui_chart_with({ names: near }) : '']
      .filter(Boolean)
      .join(' · ');
  }

  function option(t: ChartTheme, size: ChartSize) {
    const model = networkModel({ nodes, links, groups, scale, max });
    return networkOption(t, { model, layout, scale, valueLabel }, size);
  }
</script>

<ChartFrame
  {label}
  {description}
  {height}
  {loading}
  {error}
  {emptyText}
  empty={full.nodes.length === 0}
  count={full.nodes.length}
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
          <th scope="col">{itemLabel ?? m.ui_chart_item()}</th>
          {#if groups.length}<th scope="col">{m.ui_chart_group()}</th>{/if}
          <th scope="col">{valueLabel ?? m.ui_chart_value()}</th>
          <th scope="col">{m.ui_chart_linked_to()}</th>
        </tr>
      </thead>
      <tbody>
        {#each full.nodes as n (n.id)}
          <tr>
            <th scope="row">{n.label}</th>
            {#if groups.length}<td>{groupOf(n.group)}</td>{/if}
            <td>{n.display}</td>
            <td>{linkedText(n.id)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
