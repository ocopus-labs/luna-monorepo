/**
 * ECharts options for the VIZ-6 maps, from their measured models. One `geo`
 * component draws the regions (our projection and box, `geo-shape.ts`);
 * names, callouts, points and flows are `scatter` and `lines` series on it,
 * placed where the model measured them. Everything comes in the `geo` part.
 *
 * Tooltips open on hover and on tap (`triggerOn: 'mousemove|click'`); a
 * region's tooltip is looked up by its id, a mark's from its `tip`.
 *
 * Plain data, no runtime import.
 */
import { itemTooltip, toneFill, type ChartAccent } from '../engine/theme-kit';
import { tooltipHtml, type ChartTheme, type TooltipRow } from '../engine/theme';
import type { ChoroplethModel, GeoDatum } from './choropleth';
import { geoLayout, toLonLat, type MapFrame, type XY } from './geo-shape';
import { sceneFill, type SceneFill, type TextInk } from './scene';
import { introMotion } from './shared';
import { DOT_R, type SideLabel } from './geo-labels';
import type { PointBubble, PointModel } from './point-map';
import type { FlowLine, FlowModel, PlaceDot } from './flow-map';

export interface Tip {
  title: string;
  rows: TooltipRow[];
}

type TipOf = (id: string) => Tip | null;

/** The tooltip, for regions (by id) and for marks (their own `tip`). */
export function geoTooltip(t: ChartTheme, regionTip: TipOf) {
  return {
    ...itemTooltip(t),
    triggerOn: 'mousemove|click' as const,
    formatter: (p: { componentType?: string; name?: string; data?: { tip?: Tip } }) => {
      const tip = p.componentType === 'geo' ? regionTip(String(p.name ?? '')) : p.data?.tip;
      return tip ? tooltipHtml(tip.title, tip.rows) : '';
    },
  };
}

export interface RegionPaint {
  id: string;
  fill: SceneFill;
  selected?: boolean;
  /** Not a place of its own (an undetermined tract): no hover, no tooltip. */
  quiet?: boolean;
}

/** The `geo` component: every region in its fill, page-colour gaps, a ring when selected. */
export function geoBase(
  t: ChartTheme,
  o: { map: string; frame: MapFrame; regions: readonly RegionPaint[]; base?: SceneFill },
) {
  const base = sceneFill(t, o.base ?? { kind: 'muted' });
  return {
    map: o.map,
    nameProperty: 'id',
    ...geoLayout(o.frame),
    selectedMode: false,
    label: { show: false },
    tooltip: { show: true },
    itemStyle: { areaColor: base, borderColor: t.background, borderWidth: 0.8 },
    emphasis: {
      label: { show: false },
      itemStyle: { areaColor: base, borderColor: t.foreground, borderWidth: 1.2 },
    },
    regions: o.regions.map((r) => {
      const fill = sceneFill(t, r.fill);
      const ring = r.selected ? { borderColor: t.foreground, borderWidth: 2 } : {};
      return {
        name: r.id,
        itemStyle: { areaColor: fill, ...ring },
        emphasis: {
          disabled: !!r.quiet,
          itemStyle: { areaColor: fill, borderColor: t.foreground, borderWidth: 1.2 },
        },
        ...(r.quiet ? { silent: true, tooltip: { show: false } } : {}),
      };
    }),
  };
}

function inkOf(t: ChartTheme, ink: TextInk): string {
  if (ink === 'onFill') return t.background;
  if (ink === 'muted') return t.muted;
  return t.foreground;
}

/** Names drawn at measured px (inside regions, beside dots): silent text marks. */
export function textSeries(
  t: ChartTheme,
  frame: MapFrame,
  labels: readonly { text: string; at: XY; ink: TextInk; align?: 'left' | 'center' | 'right' }[],
) {
  return {
    type: 'scatter' as const,
    coordinateSystem: 'geo' as const,
    geoIndex: 0,
    silent: true,
    symbolSize: 0,
    z: 5,
    animation: false,
    data: labels.map((l) => ({
      value: toLonLat(frame, l.at),
      label: {
        show: true,
        position: 'inside' as const,
        formatter: l.text,
        color: inkOf(t, l.ink),
        fontSize: 12,
        fontFamily: t.font,
        align: l.align ?? 'center',
        verticalAlign: 'middle' as const,
      },
    })),
  };
}

/** Leader lines (callouts), drawn quiet under the dots. */
export function leaderSeries(t: ChartTheme, frame: MapFrame, segments: readonly [XY, XY][]) {
  return {
    type: 'lines' as const,
    coordinateSystem: 'geo' as const,
    geoIndex: 0,
    silent: true,
    z: 3,
    animation: false,
    lineStyle: { color: t.alpha(t.muted, 0.7), width: 1, curveness: 0 },
    data: segments.map(([a, b]) => ({ coords: [toLonLat(frame, a), toLonLat(frame, b)] })),
  };
}

const regionTipOf =
  (t: ChartTheme, model: ChoroplethModel, data: readonly GeoDatum[], words: GeoWords) =>
  (id: string): Tip | null => {
    const d = model.regions.find((r) => r.id === id);
    if (!d) return null;
    if (d.undetermined) return null;
    const row = d.row === null ? undefined : data[d.row];
    return {
      title: d.name,
      rows: [
        {
          label: words.value,
          value: row ? row.display : words.none,
          swatch: sceneFill(t, d.fill) as string,
        },
      ],
    };
  };

export interface GeoWords {
  value: string;
  none: string;
}

/** The choropleth: regions in their ramp step, names where they fit, callouts for small places. */
export function choroplethOption(
  t: ChartTheme,
  model: ChoroplethModel,
  o: { map: string; data: readonly GeoDatum[]; words: GeoWords },
) {
  const tipOf = regionTipOf(t, model, o.data, o.words);
  const f = model.frame;
  const dots = model.callouts.map((c) => {
    const fill = sceneFill(t, c.fill);
    const strong = c.fill.kind === 'tone' && c.fill.alpha >= 0.62;
    return {
      value: toLonLat(f, c.at),
      id: c.id,
      tip: tipOf(c.id),
      itemStyle: {
        color: c.fill.kind === 'muted' ? t.background : fill,
        borderColor: t.foreground,
        borderWidth: model.regions.find((r) => r.id === c.id)?.selected ? 2 : 1,
      },
      label: {
        show: true,
        position: 'inside' as const,
        formatter: String(c.n),
        color: strong ? t.background : t.foreground,
        fontSize: 10,
        fontWeight: 600,
        fontFamily: t.font,
      },
    };
  });
  const leaders = model.callouts
    .filter((c) => c.at[0] !== c.anchor[0] || c.at[1] !== c.anchor[1])
    .map((c): [XY, XY] => [c.anchor, c.at]);
  return {
    ...introMotion(t),
    tooltip: geoTooltip(t, tipOf),
    geo: geoBase(t, {
      map: o.map,
      frame: f,
      regions: model.regions.map((r) => ({
        id: r.id,
        fill: r.fill,
        selected: r.selected,
        quiet: r.undetermined,
      })),
    }),
    series: [
      leaderSeries(t, f, leaders),
      {
        type: 'scatter' as const,
        coordinateSystem: 'geo' as const,
        geoIndex: 0,
        symbol: 'circle',
        symbolSize: DOT_R * 2,
        z: 4,
        data: dots,
      },
      textSeries(t, f, model.labels),
    ],
  };
}

/** A tone's resolved colour (points, flows). */
export function toneColour(t: ChartTheme, tone: ChartAccent): string {
  return t.color(toneFill(tone));
}

/** The quiet base map under points and flows: land in the "no data" grey, state lines in the page colour. */
function baseMap(
  t: ChartTheme,
  map: string,
  frame: MapFrame,
  regions: readonly { id: string; undetermined?: boolean }[],
) {
  return geoBase(t, {
    map,
    frame,
    regions: regions.map((r) => ({ id: r.id, fill: { kind: 'muted' }, quiet: true })),
  });
}

function sideLabels(labels: readonly ({ label: SideLabel | null } | null)[]) {
  return labels.flatMap((d) =>
    d?.label
      ? [{ text: d.label.text, at: d.label.at, ink: 'foreground' as const, align: d.label.align }]
      : [],
  );
}

/** The point map: area-true dots (clusters summed) on the base map, names where measured free. */
export function pointMapOption(
  t: ChartTheme,
  model: PointModel,
  o: { map: string; tipOf: (b: PointBubble) => Tip },
) {
  const f = model.frame;
  return {
    ...introMotion(t),
    tooltip: geoTooltip(t, () => null),
    geo: baseMap(t, o.map, f, model.regions),
    series: [
      {
        type: 'scatter' as const,
        coordinateSystem: 'geo' as const,
        geoIndex: 0,
        symbol: 'circle',
        z: 4,
        data: [...model.bubbles]
          .sort((a, b) => b.r - a.r)
          .map((b) => {
            const c = toneColour(t, b.tone);
            return {
              value: toLonLat(f, b.at),
              id: b.id,
              symbolSize: b.r * 2,
              tip: o.tipOf(b),
              itemStyle: {
                color: t.alpha(c, b.members.length > 1 ? 0.45 : 0.7),
                borderColor: c,
                borderWidth: b.members.length > 1 ? 1.5 : 1,
              },
            };
          }),
      },
      textSeries(t, f, sideLabels(model.bubbles)),
    ],
  };
}

/** The flow map: curved lines (width = figure, arrow at the end, dashed while pending), place dots, names. */
export function flowMapOption(
  t: ChartTheme,
  model: FlowModel,
  o: {
    map: string;
    tone: ChartAccent;
    lineTip: (l: FlowLine) => Tip;
    placeTip: (d: PlaceDot) => Tip;
  },
) {
  const f = model.frame;
  const c = toneColour(t, o.tone);
  return {
    ...introMotion(t),
    tooltip: geoTooltip(t, () => null),
    geo: baseMap(t, o.map, f, model.regions),
    series: [
      {
        type: 'lines' as const,
        coordinateSystem: 'geo' as const,
        geoIndex: 0,
        z: 3,
        symbol: ['none', 'arrow'],
        symbolSize: 7,
        data: [...model.lines].reverse().map((l) => ({
          coords: [toLonLat(f, l.from.at), toLonLat(f, l.to.at)],
          tip: o.lineTip(l),
          lineStyle: {
            color: t.alpha(c, l.pending ? 0.9 : 0.75),
            width: l.width,
            curveness: 0.22,
            type: l.pending ? ('dashed' as const) : ('solid' as const),
          },
        })),
      },
      {
        type: 'scatter' as const,
        coordinateSystem: 'geo' as const,
        geoIndex: 0,
        symbol: 'circle',
        z: 4,
        data: model.places.map((d) => ({
          value: toLonLat(f, d.at),
          id: d.id,
          symbolSize: d.r * 2,
          tip: o.placeTip(d),
          itemStyle: {
            color: d.tone === 'muted' ? t.foreground : toneColour(t, d.tone),
            borderColor: t.background,
            borderWidth: 1.5,
          },
        })),
      },
      textSeries(t, f, sideLabels(model.places)),
    ],
  };
}
