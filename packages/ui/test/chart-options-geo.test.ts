import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ChartTheme } from '../src/charts/engine/theme';
import {
  indiaStateByGst,
  indiaStateByLgd,
  indiaStateCode,
  INDIA_STATES,
  placeKey,
} from '../src/charts/geo/regions';
import {
  choroplethModel,
  matchRows,
  SMALL_AREA,
  ZERO_ALPHA,
  type GeoDatum,
} from '../src/charts/options/choropleth';
import {
  flowModel,
  flowWidth,
  W_MAX,
  W_MIN,
  type MapFlow,
  type MapPlace,
} from '../src/charts/options/flow-map';
import { DOT_R, overlaps, placeCallouts } from '../src/charts/options/geo-labels';
import { choroplethOption, flowMapOption, pointMapOption } from '../src/charts/options/geo-option';
import {
  fitFrame,
  innerPoint,
  parseGeo,
  projectedBounds,
  projectionFor,
  toLonLat,
  toPx,
  type GeoAsset,
  type GeoMapName,
} from '../src/charts/options/geo-shape';
import { regionResolver } from '../src/charts/options/geo-resolve';
import {
  clusterPoints,
  pointModel,
  radiusOf,
  validPoint,
  type MapPoint,
} from '../src/charts/options/point-map';

const load = (name: GeoMapName) =>
  parseGeo(
    name,
    JSON.parse(readFileSync(resolve(__dirname, `../src/charts/geo/data/${name}.json`), 'utf8')),
  );
const STATES = load('india-states');
const DISTRICTS = load('india-districts');
const WORLD = load('world');

/** 7 px a character, as the other option tests measure. */
const tw = (s: string) => s.length * 7;
const t = {
  color: (c: string) => `rgba(0,0,0,1)/*${c}*/`,
  alpha: (c: string, a: number) => `${c}@${a}`,
  hatch: (c: string) => `hatch(${c})`,
  dots: (c: string) => c,
  foreground: 'fg',
  muted: 'muted',
  border: 'border',
  background: 'bg',
  font: 'Inter',
  motion: false,
  textWidth: tw,
} as unknown as ChartTheme;

const row = (place: string, value: number | null): GeoDatum => ({
  place,
  value,
  display: String(value),
});

describe('region codes', () => {
  it('maps old codes, spellings and GST/LGD codes to the 2023 ISO 3166-2:IN ids', () => {
    expect(indiaStateCode('Orissa')).toBe('IN-OD');
    expect(indiaStateCode('IN-OR')).toBe('IN-OD');
    expect(indiaStateCode('IN-TG')).toBe('IN-TS');
    expect(indiaStateCode('CT')).toBe('IN-CG');
    expect(indiaStateCode('Uttaranchal')).toBe('IN-UK');
    expect(indiaStateCode('Daman & Diu')).toBe('IN-DH');
    expect(indiaStateCode('IN-DN')).toBe('IN-DH');
    expect(indiaStateCode('J&K')).toBe('IN-JK');
    expect(indiaStateCode('Tamil Nādu')).toBe('IN-TN');
    expect(indiaStateCode('Pondicherry')).toBe('IN-PY');
    expect(indiaStateCode('mh')).toBe('IN-MH');
    expect(indiaStateCode('Atlantis')).toBeNull();
    expect(indiaStateByGst('27')).toBe('IN-MH');
    expect(indiaStateByGst(7)).toBe('IN-DL');
    expect(indiaStateByGst('38')).toBe('IN-LA');
    expect(indiaStateByGst('25')).toBe('IN-DH');
    expect(indiaStateByGst('99')).toBeNull();
    expect(indiaStateByLgd(37)).toBe('IN-LA');
    expect(indiaStateByLgd('38')).toBe('IN-DH');
  });

  it('keeps every key unique to one state', () => {
    const seen = new Map<string, string>();
    for (const s of INDIA_STATES)
      for (const k of [s.name, ...(s.aliases ?? [])]) {
        const key = placeKey(k);
        expect(seen.get(key) ?? s.id, k).toBe(s.id);
        seen.set(key, s.id);
      }
    expect(new Set(INDIA_STATES.map((s) => s.gst)).size).toBe(INDIA_STATES.length);
  });

  it('resolves districts by LGD code, name, "Name, State" and old names', () => {
    const r = regionResolver(DISTRICTS);
    expect(r('482')).toBe('482');
    expect(r('Pune')).toBe('490');
    expect(r('Aurangabad')).toBeNull(); // two states have one
    expect(r('Aurangabad, Maharashtra')).toBe('469');
    expect(r('Aurangabad, Bihar')).toBe('189');
    expect(r('Gurgaon')).toBe('62');
    expect(r('Allahabad')).toBe('120');
    expect(r('Bombay')).toBe('482');
    expect(r('Raigad')).toBe('491');
    expect(r('Chhatrapati Sambhajinagar')).toBe('469');
    expect(r('Noida')).not.toBeNull();
    expect(r('Mysore')).not.toBeNull();
    expect(r('Nowhere')).toBeNull();
  });

  it('resolves countries by code, name and common names', () => {
    const r = regionResolver(WORLD);
    expect(r('AE')).toBe('AE');
    expect(r('ae')).toBe('AE');
    expect(r('UAE')).toBe('AE');
    expect(r('United Kingdom')).toBe('GB');
    expect(r('USA')).toBe('US');
    expect(r('India')).toBe('IN');
    expect(r('Narnia')).toBeNull();
  });
});

describe('projection and fit', () => {
  it.each(['india-states', 'world'] as const)('%s: unproject inverts project', (name) => {
    const p = projectionFor(name);
    for (const ll of [
      [77.2, 28.6],
      [-74, 40.7],
      [151.2, -33.9],
    ] as const) {
      const [lon, lat] = p.unproject(p.project(ll));
      expect(lon).toBeCloseTo(ll[0], 6);
      expect(lat).toBeCloseTo(ll[1], 6);
    }
  });

  it('fits a map into its box keeping the aspect, and px ↔ lon/lat agree', () => {
    const proj = projectionFor('india-states');
    const b = projectedBounds(STATES.regions, proj);
    const f = fitFrame(b, proj, { left: 10, top: 0, width: 400, height: 1000 });
    expect(f.width).toBeCloseTo(400, 6);
    expect(f.height / f.width).toBeCloseTo((b.maxY - b.minY) / (b.maxX - b.minX), 6);
    const px = toPx(f, [77.2, 28.6]);
    const back = toLonLat(f, px);
    expect(back[0]).toBeCloseTo(77.2, 6);
    expect(back[1]).toBeCloseTo(28.6, 6);
  });

  it("puts a crescent ring's inner point inside it", () => {
    const c: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 8],
      [8, 8],
      [8, 2],
      [0, 2],
    ];
    const [x, y] = innerPoint(c);
    expect(x).toBeGreaterThan(8);
    expect(y).toBe(5);
  });
});

describe('callouts', () => {
  it('numbers callouts in reading order and nudges touching dots apart, inside the box', () => {
    const placed = placeCallouts(
      [
        { id: 'b', anchor: [50, 52] },
        { id: 'a', anchor: [50, 50] },
        { id: 'c', anchor: [10, 90] },
        { id: 'edge', anchor: [1, 1] },
      ],
      { x: 0, y: 0, w: 100, h: 100 },
    );
    expect(placed.map((c) => [c.id, c.n])).toEqual([
      ['edge', 1],
      ['a', 2],
      ['b', 3],
      ['c', 4],
    ]);
    for (let i = 0; i < placed.length; i++)
      for (let j = i + 1; j < placed.length; j++) {
        const [p, q] = [placed[i]!.at, placed[j]!.at];
        expect(Math.hypot(p[0] - q[0], p[1] - q[1])).toBeGreaterThanOrEqual(DOT_R * 2);
      }
    expect(placed.find((c) => c.id === 'a')?.at).toEqual([50, 50]);
  });
});

describe('choroplethModel', () => {
  const SALES = [
    row('IN-MH', 480),
    row('IN-KA', 310),
    row('IN-DL', 264),
    row('IN-CH', 41),
    row('IN-PY', 26),
    row('IN-LD', 2),
    row('IN-DH', 12),
    row('IN-GA', 48),
  ];

  it('keeps every small UT reachable as a numbered callout, dots apart, at any width', () => {
    for (const width of [320, 360, 640, 900]) {
      const model = choroplethModel({ asset: STATES, data: SALES, tone: 3 }, width, tw);
      const ids = model.callouts.map((c) => c.id);
      for (const ut of ['IN-CH', 'IN-DL', 'IN-PY', 'IN-LD', 'IN-DH'])
        expect(ids, `${ut} at ${width}`).toContain(ut);
      expect(model.callouts.map((c) => c.n)).toEqual(ids.map((_, i) => i + 1));
      for (let i = 0; i < model.callouts.length; i++)
        for (let j = i + 1; j < model.callouts.length; j++) {
          const [p, q] = [model.callouts[i]!.at, model.callouts[j]!.at];
          expect(Math.hypot(p[0] - q[0], p[1] - q[1])).toBeGreaterThanOrEqual(DOT_R * 2);
        }
      expect(model.height).toBeGreaterThanOrEqual(220);
    }
  });

  it('calls out a big state only when it has a figure and is small at this size', () => {
    const model = choroplethModel({ asset: STATES, data: SALES, tone: 3 }, 900, tw);
    expect(model.callouts.map((c) => c.id)).not.toContain('IN-MH');
    expect(model.callouts.map((c) => c.id)).not.toContain('IN-SK'); // small, but no figure and not a UT
  });

  it('names a region inside only where it fits, never two names on top of each other', () => {
    const model = choroplethModel({ asset: STATES, data: SALES, tone: 3 }, 900, tw);
    expect(model.labels.map((l) => l.text)).toContain('Maharashtra');
    const boxes = model.labels.map((l) => ({
      x: l.at[0] - tw(l.text) / 2,
      y: l.at[1] - 8,
      w: tw(l.text),
      h: 16,
    }));
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++)
        expect(overlaps(boxes[i]!, boxes[j]!, 0)).toBe(false);
  });

  it('ranks every place with a figure, highest first', () => {
    const model = choroplethModel({ asset: STATES, data: SALES, tone: 3 }, 640, tw);
    expect(model.ranked.map((r) => r.id)).toEqual([
      'IN-MH',
      'IN-KA',
      'IN-DL',
      'IN-GA',
      'IN-CH',
      'IN-PY',
      'IN-DH',
      'IN-LD',
    ]);
  });

  it('tells zero apart from no data, and draws every state at zero', () => {
    const model = choroplethModel(
      { asset: STATES, data: [row('IN-MH', 0), row('IN-GA', 0)], tone: 3 },
      640,
      tw,
    );
    expect(model.regions.find((r) => r.id === 'IN-MH')?.fill).toEqual({
      kind: 'tone',
      tone: 3,
      alpha: ZERO_ALPHA,
    });
    expect(model.regions.find((r) => r.id === 'IN-KA')?.fill).toEqual({ kind: 'muted' });
    expect(model.shows).toEqual({ none: true, zero: true });
  });

  it('names unknown places and undrawable figures, and the last row for a place wins', () => {
    const model = choroplethModel(
      {
        asset: STATES,
        data: [
          row('Atlantis', 5),
          row('Orissa', 10),
          row('IN-OD', 20),
          row('IN-KA', -4),
          row('IN-TN', Number.NaN),
          row('IN-GA', null),
        ],
        tone: 3,
      },
      640,
      tw,
    );
    expect(model.unknown).toEqual(['Atlantis']);
    expect(model.invalid).toEqual(['IN-KA', 'IN-TN']);
    expect(model.ranked.map((r) => [r.id, r.value])).toEqual([['IN-OD', 20]]);
  });

  it('diverges around a real midpoint (below it destructive)', () => {
    const model = choroplethModel(
      {
        asset: STATES,
        data: [row('IN-MH', 12), row('IN-GJ', -11), row('IN-KL', 0)],
        tone: 1,
        midpoint: 0,
      },
      640,
      tw,
    );
    const fill = (id: string) => model.regions.find((r) => r.id === id)?.fill;
    expect(fill('IN-GJ')).toMatchObject({ kind: 'tone', tone: 'destructive' });
    expect(fill('IN-MH')).toMatchObject({ kind: 'tone', tone: 1 });
    expect(fill('IN-KL')).toEqual({ kind: 'muted' });
    expect(model.invalid).toEqual([]);
  });

  it("draws one state's districts with `within`, and refuses a district elsewhere", () => {
    const model = choroplethModel(
      { asset: DISTRICTS, within: 'IN-MH', data: [row('Pune', 4), row('Chennai', 3)], tone: 3 },
      640,
      tw,
    );
    expect(
      model.regions.every((r) => DISTRICTS.regions.find((d) => d.id === r.id)?.state === 'IN-MH'),
    ).toBe(true);
    expect(model.unknown).toEqual(['Chennai']);
  });

  it('matchRows needs no geometry beyond ids', () => {
    const asset: GeoAsset = {
      name: 'world',
      regions: [
        {
          id: 'AE',
          name: 'United Arab Emirates',
          polygons: [
            [
              [
                [0, 0],
                [1, 0],
                [1, 1],
                [0, 0],
              ],
            ],
          ],
        },
      ],
    };
    const m = matchRows(asset, asset.regions, [row('UAE', 3), row('XX', 1)], false);
    expect([...m.byRegion]).toEqual([['AE', 0]]);
    expect(m.unknown).toEqual(['XX']);
  });

  it('builds an option: one geo component, regions by id, callout dots that take a tap', () => {
    const model = choroplethModel(
      { asset: STATES, data: SALES, tone: 3, selected: 'IN-CH' },
      640,
      tw,
    );
    const opt = choroplethOption(t, model, {
      map: 'india-states',
      data: SALES,
      words: { value: 'Net sales', none: 'No data' },
    });
    expect(opt.geo.nameProperty).toBe('id');
    expect(opt.geo.projection).toBeDefined();
    expect(opt.geo.regions).toHaveLength(model.regions.length);
    expect(opt.geo.regions.find((r) => r.name === 'IN-CH')?.itemStyle).toMatchObject({
      borderWidth: 2,
    });
    const quiet = opt.geo.regions.filter((r) => 'silent' in r);
    expect(quiet.length).toBe(model.regions.filter((r) => r.undetermined).length);
    expect(opt.tooltip.triggerOn).toBe('mousemove|click');
    const dots = opt.series[1] as { data: { id: string }[] };
    expect(dots.data.map((d) => d.id).sort()).toEqual(model.callouts.map((c) => c.id).sort());
    const html = opt.tooltip.formatter({ componentType: 'geo', name: 'IN-MH' });
    expect(html).toContain('Maharashtra');
    expect(html).toContain('480');
    expect(opt.tooltip.formatter({ componentType: 'geo', name: 'IN-X1' })).toBe('');
  });

  it('SMALL_AREA is about a 12 px square', () => {
    expect(SMALL_AREA).toBe(144);
  });
});

describe('pointModel', () => {
  const P = (
    id: string,
    [lat, lon]: [number, number],
    value: number,
    group?: string,
  ): MapPoint => ({
    id,
    label: id,
    lat,
    lon,
    value,
    display: String(value),
    ...(group ? { group } : {}),
  });
  const pts = [
    P('Andheri', [19.12, 72.85], 100),
    P('Bandra', [19.06, 72.84], 80),
    P('Thane', [19.22, 72.98], 30, 'fr'),
    P('Delhi', [28.63, 77.22], 90),
    P('Chennai', [13.08, 80.27], 40),
    P('Bad', [Number.NaN, 0], 3),
    P('Zero', [20, 78], 0),
    P('Dubai', [25.2, 55.27], 5),
  ];
  const more = (n: string, c: number) => `${n} +${c}`;

  it('sizes dots by area, and refuses places without a location or figure', () => {
    expect(radiusOf(100, 100, 20)).toBe(20);
    expect(radiusOf(25, 100, 20)).toBe(10);
    expect(validPoint(pts[5]!)).toBe(false);
    expect(validPoint(pts[6]!)).toBe(false);
  });

  it('clusters crowded dots of one group, names the cluster, and keeps groups apart', () => {
    const model = pointModel({ asset: STATES, points: pts, moreText: more }, 360, tw);
    expect(model.invalid).toEqual(['Bad', 'Zero']);
    expect(model.outside).toEqual(['Dubai']);
    const mumbai = model.bubbles.find((b) => b.members.includes(0));
    expect(mumbai?.members).toEqual([0, 1]);
    expect(mumbai?.name).toBe('Andheri +1');
    expect(model.bubbles.find((b) => b.members.includes(2))?.members).toEqual([2]);
    expect(model.ranked.map((i) => pts[i]!.id)).toEqual([
      'Andheri',
      'Delhi',
      'Bandra',
      'Chennai',
      'Thane',
    ]);
  });

  it('never lets two names overlap', () => {
    const model = pointModel({ asset: STATES, points: pts, moreText: more }, 640, tw);
    const boxes = model.bubbles.flatMap((b) =>
      b.label
        ? [
            {
              x:
                b.label.align === 'right'
                  ? b.label.at[0] - tw(b.label.text)
                  : b.label.align === 'center'
                    ? b.label.at[0] - tw(b.label.text) / 2
                    : b.label.at[0],
              y: b.label.at[1] - 8,
              w: tw(b.label.text),
              h: 16,
            },
          ]
        : [],
    );
    expect(boxes.length).toBeGreaterThan(0);
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++)
        expect(overlaps(boxes[i]!, boxes[j]!, 0)).toBe(false);
  });

  it('clusterPoints is greedy, biggest first', () => {
    const px = new Map<number, [number, number]>([
      [0, [0, 0]],
      [1, [5, 0]],
      [2, [100, 0]],
    ]);
    const c = clusterPoints(
      [P('a', [0, 0], 10), P('b', [0, 0], 5), P('c', [0, 0], 1)],
      [0, 1, 2],
      px,
      () => 10,
    );
    expect(c.map((x) => x.members)).toEqual([[0, 1], [2]]);
  });

  it('builds an option: area-true dots on a silent base map', () => {
    const model = pointModel({ asset: STATES, points: pts, moreText: more }, 640, tw);
    const opt = pointMapOption(t, model, {
      map: 'india-states',
      tipOf: (b) => ({ title: b.name, rows: [] }),
    });
    expect(opt.geo.regions.every((r) => 'silent' in r)).toBe(true);
    const dots = opt.series[0] as { data: { symbolSize: number }[] };
    expect(dots.data).toHaveLength(model.bubbles.length);
    expect(Math.max(...dots.data.map((d) => d.symbolSize))).toBeLessThanOrEqual(2 * 22 * 1.4);
  });
});

describe('flowModel', () => {
  const places: MapPlace[] = [
    { id: 'dc', label: 'Bhiwandi DC', lat: 19.3, lon: 73.06, kind: 'dc' },
    { id: 'pune', label: 'Pune', lat: 18.52, lon: 73.86 },
    { id: 'blr', label: 'Bengaluru', lat: 12.97, lon: 77.59 },
    { id: 'nowhere', label: 'Nowhere', lat: Number.NaN, lon: 0 },
  ];
  const F = (from: string, to: string, value: number, pending = false): MapFlow => ({
    from,
    to,
    value,
    display: String(value),
    pending,
  });
  const flows = [
    F('dc', 'pune', 100),
    F('dc', 'blr', 50, true),
    F('pune', 'dc', 10),
    F('dc', 'ghost', 5),
    F('dc', 'nowhere', 5),
    F('pune', 'pune', 3),
    F('blr', 'pune', 0),
  ];

  it('draws valid flows biggest first and names the rest by reason', () => {
    const model = flowModel(
      { asset: STATES, places, flows, kinds: [{ key: 'dc', label: 'DC', tone: 3, hub: true }] },
      640,
      tw,
    );
    expect(model.ranked).toEqual([0, 1, 2]);
    expect(model.unknown).toEqual(['Bhiwandi DC → ghost', 'Bhiwandi DC → Nowhere']);
    expect(model.same).toEqual(['Pune → Pune']);
    expect(model.invalid).toEqual(['Bengaluru → Pune']);
    const dc = model.places.find((p) => p.id === 'dc');
    expect(dc?.r).toBeGreaterThan(model.places.find((p) => p.id === 'pune')!.r);
    expect(dc?.out).toBe(150);
    expect(dc?.in).toBe(10);
  });

  it('widths are linear in the figure', () => {
    expect(flowWidth(100, 100)).toBe(W_MAX);
    expect(flowWidth(0, 100)).toBe(W_MIN);
    expect(flowWidth(50, 100)).toBeCloseTo((W_MIN + W_MAX) / 2, 6);
  });

  it('builds an option: arrows, curves, pending dashed', () => {
    const model = flowModel({ asset: STATES, places, flows }, 640, tw);
    const opt = flowMapOption(t, model, {
      map: 'india-states',
      tone: 1,
      lineTip: () => ({ title: '', rows: [] }),
      placeTip: () => ({ title: '', rows: [] }),
    });
    const lines = opt.series[0] as {
      symbol: string[];
      data: { lineStyle: { type: string; curveness: number } }[];
    };
    expect(lines.symbol).toEqual(['none', 'arrow']);
    expect(lines.data.map((d) => d.lineStyle.type).sort()).toEqual(['dashed', 'solid', 'solid']);
    expect(lines.data.every((d) => d.lineStyle.curveness > 0)).toBe(true);
  });
});
