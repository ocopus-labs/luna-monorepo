<script lang="ts" module>
  import type { GeoDatum as GeoDatumOf } from './options/choropleth';
  import type { GeoAsset as GeoAssetOf, GeoMapName as GeoMapNameOf } from './options/geo-shape';

  export type GeoDatum = GeoDatumOf;
  export type GeoAsset = GeoAssetOf;
  export type GeoMapName = GeoMapNameOf;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import ChartFrame, { type ChartError } from './ChartFrame.svelte';
  import MapRankList, { type MapRankRow } from './MapRankList.svelte';
  import ScaleLegend, { type ScaleLegendState } from './ScaleLegend.svelte';
  import EChart from './engine/EChart.svelte';
  import type { ChartTheme } from './engine/theme';
  import type { ChartAccent } from './engine/theme-kit';
  import { pageTextWidth } from './engine/text-measure';
  import { useGeoAsset } from './geo/geo-asset.svelte';
  import { mapKey, mapPart } from './geo/map-part';
  import { leftOutNote } from './legend';
  import { choroplethModel, drawnRegions, ZERO_ALPHA } from './options/choropleth';
  import { choroplethOption } from './options/geo-option';
  import { rampSteps } from './options/matrix';
  import { sceneFillCss } from './options/scene';
  import { cn } from '../utils';
  import { scaleText } from './options/parts';
  import type { ValueScale } from './options/scale';
  import { geoNote, geoSource } from './options/geo-words';

  /**
   * A figure per place on a map (VIZ-6): India's states and union
   * territories, one state's districts (`map="india-districts"` +
   * `within`), or the world. India's boundary is the Survey of India's
   * (docs/legal/india-map-boundary.md), in every map.
   *
   * Readable by construction (`options/choropleth.ts`): places match by
   * code (ISO 3166-2:IN, LGD, ISO 3166-1; common spellings too), and one the
   * map hasn't got is named in the note. Colour is one tone at stepped alpha
   * (diverging only around a real `midpoint`), zero apart from "no data",
   * both in the scale. Names go inside the regions with room; a place too
   * small to see gets a dot and its name beside the map (the small UTs
   * always). The ranked list beside the map names every place with a
   * figure and, with `onRegionClick`, selects it. Tooltips on hover and on
   * tap, the arrow keys read the ranking, and a hidden table lists it.
   * Draws with the `geo` part; the map is a static asset fetched on mount.
   */
  interface Props {
    label: string;
    description?: string;
    map?: GeoMapName;
    /** One state's districts (ISO 3166-2:IN), with `map="india-districts"`. */
    within?: string | null;
    data: readonly GeoDatum[];
    /** What the figure is ("Net sales"), in the scale, tooltip and table. */
    valueLabel?: string;
    /** How the scale's end figures read (rows carry their own `display`). */
    scale?: ValueScale;
    min?: number;
    max?: number;
    /** A real midpoint (growth 0 %, target 100): the ramp diverges around it. */
    midpoint?: number;
    tone?: ChartAccent;
    selected?: string | null;
    /** A tap on a region or its row (region id). */
    onRegionClick?: (id: string) => void;
    /** Title of the ranked list ("Highest first"). */
    rankLabel?: string;
    /** Rows shown before "Show all". */
    rankMax?: number;
    /** Header of the places' column in the table ("State"). */
    placeLabel?: string;
    noneLabel?: string;
    zeroLabel?: string;
    /** The map, already loaded (tests, a page that has it). */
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
    data,
    valueLabel,
    scale,
    min,
    max,
    midpoint,
    tone = 3,
    selected = null,
    onRegionClick,
    rankLabel,
    rankMax = 10,
    placeLabel,
    noneLabel,
    zeroLabel,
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
  const words = $derived({ value: valueWord, none: noneLabel ?? m.ui_chart_no_data() });
  let width = $state(0);
  const model = $derived(
    geo.asset
      ? choroplethModel(
          { asset: geo.asset, within, data, tone, min, max, midpoint, selected },
          width || 640,
          pageTextWidth(),
        )
      : null,
  );
  const key = $derived(mapKey(map, within));
  const parts = $derived(geo.asset ? [mapPart(key, drawnRegions(geo.asset, within))] : []);
  const fmt = $derived(scaleText(scale));
  const anyFigure = $derived(!!model && model.ranked.some((r) => r.value !== 0));
  const steps = $derived(model && anyFigure ? rampSteps(model.scale, tone) : []);
  const legendStates = $derived<ScaleLegendState[]>([
    ...(model?.shows.zero
      ? [
          {
            key: 'zero',
            label: zeroLabel ?? m.ui_chart_geo_zero(),
            fill: { kind: 'tone', tone, alpha: ZERO_ALPHA },
          } as const,
        ]
      : []),
    ...(model?.shows.none
      ? [{ key: 'none', label: words.none, fill: { kind: 'muted' } } as const]
      : []),
  ]);
  const note = $derived(
    model ? geoNote(model.unknown, leftOutNote(model.invalid.map((label) => ({ label })))) : null,
  );
  const rows = $derived<MapRankRow[]>(
    (model?.ranked ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      display: data[r.row]?.display ?? '',
      swatch: r.fill,
    })),
  );
  const frameError = $derived<ChartError | null>(
    error ?? (geo.failed ? { message: m.ui_chart_geo_load_failed(), onRetry: geo.retry } : null),
  );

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
    return choroplethOption(t, model, { map: key, data, words });
  }

  const events = {
    click: (p: unknown) => {
      const e = p as { componentType?: string; name?: string; data?: { id?: string } };
      const id = e.componentType === 'geo' ? e.name : e.data?.id;
      const region = id ? model?.regions.find((r) => r.id === id) : undefined;
      if (region && !region.undetermined) onRegionClick?.(region.id);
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
  empty={data.length === 0}
  count={rows.length}
  {readout}
  {note}
  class={className}
>
  {#snippet colourScale()}
    <ScaleLegend
      title={valueWord}
      {steps}
      low={fmt(model?.scale.min ?? 0)}
      high={fmt(model?.scale.max ?? 0)}
      mid={model?.scale.midpoint == null ? null : fmt(model.scale.midpoint)}
      states={legendStates}
    />
  {/snippet}
  {#snippet chart()}
    <div class="w-full" bind:clientWidth={width} data-map>
      {#if model}
        {#key key}
          <div style:height="{model.height}px">
            <EChart {parts} {option} {events} class="h-full w-full" />
          </div>
        {/key}
        {#if model.callouts.length}
          <ol
            class="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground"
            data-map-callouts
          >
            {#each model.callouts as c (c.id)}
              {@const d = model.regions.find((r) => r.id === c.id)}
              {@const row = d?.row == null ? undefined : data[d.row]}
              {@const css = sceneFillCss(c.fill)}
              {@const strong = c.fill.kind === 'tone' && c.fill.alpha >= 0.62}
              <li class="flex items-center gap-1.5">
                <span
                  class={cn(
                    'grid size-4 shrink-0 place-items-center rounded-full border border-foreground text-[10px] leading-none font-semibold tabular-nums',
                    strong ? 'text-background' : 'text-foreground',
                  )}
                  style:background={c.fill.kind === 'muted' ? undefined : css.background}
                  >{c.n}</span
                >
                <span class="text-foreground">{d?.short}</span>
                <span class="tabular-nums">{row ? (row.short ?? row.display) : words.none}</span>
              </li>
            {/each}
          </ol>
        {/if}
      {/if}
    </div>
  {/snippet}
  {#snippet aside()}
    <div class="flex flex-col gap-3">
      <MapRankList
        title={rankLabel ?? m.ui_chart_geo_ranked()}
        {rows}
        {selected}
        onSelect={onRegionClick}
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
