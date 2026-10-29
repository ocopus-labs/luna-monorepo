<script lang="ts" module>
  import type { MapGroup as MapGroupOf, MapPoint as MapPointOf } from './options/point-map';

  export type MapPoint = MapPointOf;
  export type MapGroup = MapGroupOf;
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
  import type { GeoAsset, GeoMapName } from './options/geo-shape';
  import { pointMapOption, type Tip } from './options/geo-option';
  import { geoNote, geoSource } from './options/geo-words';
  import { pointModel, type PointBubble } from './options/point-map';
  import { drawnRegions } from './options/choropleth';
  import { scaleText } from './options/parts';
  import type { ValueScale } from './options/scale';

  /**
   * Outlets or customers **by city** on a map (VIZ-6): a dot per place whose
   * area is its figure. Aggregates only: never a person's address (PII
   * rules); pass a city's or an outlet's own location.
   *
   * Readable by construction (`options/point-map.ts`): dots that would
   * overlap at this size are one cluster ("Mumbai +3", its tooltip lists
   * them), a name goes beside its dot only where there is room, and the
   * ranked list names every place. A place without a location, or off this
   * map, is named in the note. Tooltips on hover and on tap, the arrow keys
   * read the ranking, a hidden table lists it. Draws with the `geo` part.
   */
  interface Props {
    label: string;
    description?: string;
    map?: GeoMapName;
    within?: string | null;
    points: readonly MapPoint[];
    /** Colour by group (outlet kind), each in the legend; dots cluster only within a group. */
    groups?: readonly MapGroup[];
    tone?: ChartAccent;
    /** What a dot's size is ("Customers"). */
    valueLabel?: string;
    /** How a cluster's summed figure reads (one currency). */
    scale?: ValueScale;
    selected?: string | null;
    onPointClick?: (id: string) => void;
    rankLabel?: string;
    rankMax?: number;
    placeLabel?: string;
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
    points,
    groups = [],
    tone = 3,
    valueLabel,
    scale,
    selected = null,
    onPointClick,
    rankLabel,
    rankMax = 10,
    placeLabel,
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
      ? pointModel(
          {
            asset: geo.asset,
            within,
            points,
            groups,
            tone,
            moreText: (name, more) => m.ui_chart_geo_cluster({ name, count: more }),
          },
          width || 640,
          pageTextWidth(),
        )
      : null,
  );
  const key = $derived(mapKey(map, within));
  const parts = $derived(geo.asset ? [mapPart(key, drawnRegions(geo.asset, within))] : []);
  const fmt = $derived(scaleText(scale));
  const groupTone = $derived(new Map(groups.map((g) => [g.key, g.tone])));
  const toneOf = (i: number): ChartAccent => groupTone.get(points[i]?.group ?? '') ?? tone;
  const rows = $derived<MapRankRow[]>(
    (model?.ranked ?? []).map((i) => {
      const p = points[i];
      return {
        id: p?.id ?? String(i),
        name: p?.label ?? '',
        display: p?.display ?? '',
        colour: toneFill(toneOf(i)),
        mark: 'dot',
      };
    }),
  );
  const legend = $derived<ChartLegendItem[]>(
    groups.map((g) => ({ key: g.key, label: g.label, colour: toneFill(g.tone), mark: 'dot' })),
  );
  const note = $derived(
    model
      ? geoNote(
          [],
          model.invalid.length
            ? m.ui_chart_geo_no_location({ names: model.invalid.join(', ') })
            : null,
          model.outside.length ? m.ui_chart_geo_outside({ names: model.outside.join(', ') }) : null,
        )
      : null,
  );
  const frameError = $derived<ChartError | null>(
    error ?? (geo.failed ? { message: m.ui_chart_geo_load_failed(), onRetry: geo.retry } : null),
  );

  function tipOf(t: ChartTheme) {
    const swatch = (i: number) => t.color(toneFill(toneOf(i)));
    return (b: PointBubble): Tip => {
      const first = b.members[0] ?? 0;
      if (b.members.length === 1) {
        const p = points[first];
        return {
          title: p?.label ?? '',
          rows: [{ label: valueWord, value: p?.display ?? '', swatch: swatch(first) }],
        };
      }
      const shown = b.members.slice(0, 8);
      const more = b.members.length - shown.length;
      return {
        title: b.name,
        rows: [
          ...shown.map((i) => ({
            label: points[i]?.label ?? '',
            value: points[i]?.display ?? '',
            swatch: swatch(i),
          })),
          ...(more > 0
            ? [{ label: m.ui_chart_more({ count: more }), value: '', swatch: 'transparent' }]
            : []),
          { label: m.ui_chart_geo_total(), value: fmt(b.value), swatch: 'transparent' },
        ],
      };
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
    return pointMapOption(t, model, { map: key, tipOf: tipOf(t) });
  }

  const events = {
    click: (p: unknown) => {
      const id = (p as { data?: { id?: string } }).data?.id;
      if (id && !id.startsWith('cluster:')) onPointClick?.(id);
    },
  };
</script>

<ChartFrame
  {label}
  {description}
  height="h-80"
  loading={loading || (!geo.asset && !frameError)}
  error={frameError}
  {emptyText}
  empty={points.length === 0}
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
            <EChart {parts} {option} {events} class="h-full w-full" />
          </div>
        {/key}
      {/if}
    </div>
  {/snippet}
  {#snippet aside()}
    <div class="flex flex-col gap-3">
      <MapRankList
        title={rankLabel ?? m.ui_chart_geo_ranked()}
        {rows}
        {selected}
        onSelect={onPointClick}
        max={rankMax}
      />
      <p class="text-xs text-pretty text-muted-foreground" data-map-source>{geoSource(map)}</p>
    </div>
  {/snippet}
  {#snippet table()}
    <table>
      <caption>{label}. {geoSource(map)}</caption>
      <thead>
        <tr>
          <th scope="col">{placeLabel ?? m.ui_chart_geo_place()}</th>
          <th scope="col">{valueWord}</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as r (r.id)}
          <tr><th scope="row">{r.name}</th><td>{r.display}</td></tr>
        {/each}
      </tbody>
    </table>
  {/snippet}
</ChartFrame>
