<script lang="ts" module>
  import type {
    MapFlow as MapFlowOf,
    MapPlace as MapPlaceOf,
    MapPlaceKind as MapPlaceKindOf,
  } from './options/flow-map';

  export type MapFlow = MapFlowOf;
  export type MapPlace = MapPlaceOf;
  export type MapPlaceKind = MapPlaceKindOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError, type ChartLegendItem } from './ChartFrame.svelte';
  import MapRankList, { type MapRankRow } from './MapRankList.svelte';
  import EChart from './engine/EChart.svelte';
  import type { ChartTheme } from './engine/theme';
  import { toneFill, type ChartAccent } from './engine/theme-kit';
  import { pageTextWidth } from './engine/text-measure';
  import { useGeoAsset } from './geo/geo-asset.svelte';
  import { mapKey, mapPart } from './geo/map-part';
  import { drawnRegions } from './options/choropleth';
  import { flowModel, type FlowLine, type PlaceDot } from './options/flow-map';
  import { flowMapOption, type Tip } from './options/geo-option';
  import type { GeoAsset, GeoMapName } from './options/geo-shape';
  import { geoNote, geoSource } from './options/geo-words';
  import { scaleText } from './options/parts';
  import type { ValueScale } from './options/scale';

  /**
   * What moved between places, on a map (VIZ-6): stock transfers DC →
   * stores, HQ → outlets. Each flow is a curved line, its width the figure,
   * an arrow where it arrives; a pending flow (in transit) is dashed, with
   * its own legend entry. Places are dots (hubs bigger), coloured by kind.
   *
   * Readable by construction (`options/flow-map.ts`): a name goes beside its
   * dot only where there is room, busiest first; the ranked list names every
   * flow. A flow to a place that isn't listed (or has no location), from a
   * place to itself, or without a figure above zero, is named in the note.
   * Tooltips on hover and on tap, the arrow keys read the flows, a hidden
   * table lists them. For flows without geography use `SankeyChart`.
   * Draws with the `geo` part.
   */
  interface Props {
    label: string;
    description?: string;
    map?: GeoMapName;
    within?: string | null;
    places: readonly MapPlace[];
    flows: readonly MapFlow[];
    kinds?: readonly MapPlaceKind[];
    tone?: ChartAccent;
    /** What a flow's figure is ("Units moved"). */
    valueLabel?: string;
    /** How a place's summed in and out read (one unit or currency). */
    scale?: ValueScale;
    flowLabel?: string;
    pendingLabel?: string;
    rankLabel?: string;
    rankMax?: number;
    asset?: GeoAsset;
    loading?: boolean;
    error?: ChartError | null;
    emptyText?: string;
    class?: string;
  }

  let {
    label,
    description,
    map = 'india-states',
    within = null,
    places,
    flows,
    kinds = [],
    tone = 5,
    valueLabel,
    scale,
    flowLabel,
    pendingLabel,
    rankLabel,
    rankMax = 10,
    asset: preloaded,
    loading = false,
    error = null,
    emptyText,
    class: className,
  }: Props = $props();

  const geo = useGeoAsset(
    () => map,
    () => preloaded,
  );
  const valueWord = $derived(valueLabel ?? m.ui_chart_value());
  let width = $state(0);
  const model = $derived(
    geo.asset
      ? flowModel({ asset: geo.asset, within, places, flows, kinds }, width || 640, pageTextWidth())
      : null,
  );
  const key = $derived(mapKey(map, within));
  const parts = $derived(geo.asset ? [mapPart(key, drawnRegions(geo.asset, within))] : []);
  const fmt = $derived(scaleText(scale));
  const nameOf = (id: string) => places.find((p) => p.id === id)?.label ?? id;
  const flowName = (i: number) => {
    const f = flows[i];
    return f ? m.ui_chart_flow_link({ from: nameOf(f.from), to: nameOf(f.to) }) : '';
  };
  const rows = $derived<MapRankRow[]>(
    (model?.ranked ?? []).map((i) => ({
      id: String(i),
      name: flowName(i),
      display: flows[i]?.display ?? '',
      colour: toneFill(tone),
      mark: flows[i]?.pending ? 'dashed' : 'line',
    })),
  );
  const pending = $derived(model?.lines.some((l) => l.pending) ?? false);
  const legend = $derived<ChartLegendItem[]>([
    { key: '__flow', label: flowLabel ?? valueWord, colour: toneFill(tone), mark: 'line' },
    ...(pending
      ? [
          {
            key: '__pending',
            label: pendingLabel ?? m.ui_chart_pending(),
            colour: toneFill(tone),
            mark: 'dashed' as const,
          },
        ]
      : []),
    ...kinds.map((k) => ({
      key: k.key,
      label: k.label,
      colour: toneFill(k.tone),
      mark: 'dot' as const,
    })),
  ]);
  const note = $derived(
    model
      ? geoNote(
          [],
          model.unknown.length
            ? m.ui_chart_geo_flow_unknown({ names: model.unknown.join(', ') })
            : null,
          model.same.length ? m.ui_chart_geo_same_place({ names: model.same.join(', ') }) : null,
          model.invalid.length ? m.ui_chart_left_out({ names: model.invalid.join(', ') }) : null,
        )
      : null,
  );
  const frameError = $derived<ChartError | null>(
    error ?? (geo.failed ? { message: m.ui_chart_geo_load_failed(), onRetry: geo.retry } : null),
  );

  function tips(t: ChartTheme) {
    const c = t.color(toneFill(tone));
    return {
      lineTip: (l: FlowLine): Tip => ({
        title: flowName(l.index),
        rows: [
          {
            label: l.pending ? (pendingLabel ?? m.ui_chart_pending()) : valueWord,
            value: flows[l.index]?.display ?? '',
            swatch: c,
            ...(l.pending ? { hatched: true, dashed: true } : {}),
          },
        ],
      }),
      placeTip: (d: PlaceDot): Tip => ({
        title: d.name,
        rows: [
          ...(d.out > 0 ? [{ label: m.ui_chart_flow_out(), value: fmt(d.out), swatch: c }] : []),
          ...(d.in > 0 ? [{ label: m.ui_chart_flow_in(), value: fmt(d.in), swatch: c }] : []),
        ],
      }),
    };
  }

  function readout(i: number): string {
    const r = rows[i];
    if (!r) return '';
    return m.ui_chart_geo_readout({
      place: r.name,
      value: r.display,
      rank: i + 1,
      count: rows.length,
    });
  }

  function option(t: ChartTheme) {
    if (!model) return {};
    return flowMapOption(t, model, { map: key, tone, ...tips(t) });
  }
</script>

<ChartFrame
  {label}
  {description}
  height="h-80"
  loading={loading || (!geo.asset && !frameError)}
  error={frameError}
  {emptyText}
  empty={flows.length === 0}
  count={rows.length}
  {readout}
  {legend}
  {note}
  class={className}
>
  {#snippet chart()}
    <div class="w-full" bind:clientWidth={width} data-map>
      {#if model}
        {#key key}
          <div style:height="{model.height}px">
            <EChart {parts} {option} class="h-full w-full" />
          </div>
        {/key}
      {/if}
    </div>
  {/snippet}
  {#snippet aside()}
    <div class="flex flex-col gap-3">
      <MapRankList title={rankLabel ?? m.ui_chart_geo_ranked()} {rows} max={rankMax} />
      <p class="text-xs text-pretty text-muted-foreground" data-map-source>{geoSource(map)}</p>
    </div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}. {geoSource(map)}</caption>
      <thead>
        <tr>
          <th scope="col">{m.ui_chart_from()}</th>
          <th scope="col">{m.ui_chart_to()}</th>
          <th scope="col">{valueWord}</th>
        </tr>
      </thead>
      <tbody>
        {#each model?.ranked ?? [] as i (i)}
          {@const f = flows[i]}
          <tr>
            <th scope="row">{nameOf(f?.from ?? '')}</th>
            <td>{nameOf(f?.to ?? '')}</td>
            <td>{f?.display}{f?.pending ? ` (${pendingLabel ?? m.ui_chart_pending()})` : ''}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
