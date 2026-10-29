/**
 * Turns a caller's place into a region id of a map (VIZ-6): the id itself,
 * a state's old code or spelling (`indiaStateCode`), a district's LGD code,
 * name, "Name, State" or old name, a country's alpha-2 code or name. Null
 * when the map has no such place (the chart names it in its note).
 *
 * Plain data, no runtime import.
 */
import { COUNTRY_ALIASES, DISTRICT_ALIASES, indiaStateCode, placeKey } from '../geo/regions';
import type { GeoAsset } from './geo-shape';

type Index = ReadonlyMap<string, string>;

interface Indexes {
  ids: ReadonlySet<string>;
  /** Name key → id ('' when two places share the name: it needs its state). */
  byName: Index;
  /** "IN-MH|pune" → id. */
  byStateName: Index;
}

function indexesOf(asset: GeoAsset): Indexes {
  const byName = new Map<string, string>();
  const byStateName = new Map<string, string>();
  for (const r of asset.regions.filter((x) => !x.undetermined)) {
    const k = placeKey(r.name);
    byName.set(k, byName.has(k) ? '' : r.id);
    if (r.state) byStateName.set(`${r.state}|${k}`, r.id);
  }
  if (asset.name === 'world')
    for (const [alias, id] of Object.entries(COUNTRY_ALIASES)) byName.set(placeKey(alias), id);
  return { ids: new Set(asset.regions.map((r) => r.id)), byName, byStateName };
}

/** What is being looked up, and in which map's indexes. */
interface Ask {
  text: string;
  x: Indexes;
}

/** The current name for an old district name in one state, else the name itself. */
function aliasIn(o: { state: string; name: string }): string {
  const table = DISTRICT_ALIASES[o.state] ?? {};
  const hit = Object.entries(table).find(([a]) => placeKey(a) === placeKey(o.name));
  return hit ? hit[1] : o.name;
}

/** "Aurangabad, Maharashtra" → the district in that state (undefined: no state given). */
function districtInState({ text, x }: Ask): string | null | undefined {
  const comma = text.lastIndexOf(',');
  const state = comma > 0 ? indiaStateCode(text.slice(comma + 1)) : null;
  if (!state) return undefined;
  const name = aliasIn({ state, name: text.slice(0, comma).trim() });
  return x.byStateName.get(`${state}|${placeKey(name)}`) ?? null;
}

/** An old district name, wherever the alias table has it. */
function districtByAlias({ text, x }: Ask): string | null {
  for (const state of Object.keys(DISTRICT_ALIASES)) {
    const target = aliasIn({ state, name: text });
    if (target !== text) return x.byStateName.get(`${state}|${placeKey(target)}`) ?? null;
  }
  return null;
}

function district(ask: Ask): string | null {
  const scoped = districtInState(ask);
  if (scoped !== undefined) return scoped;
  return ask.x.byName.get(placeKey(ask.text)) || districtByAlias(ask);
}

/** The id when this map has it. */
const known = (x: Indexes, id: string | null | undefined) => (id && x.ids.has(id) ? id : null);

const BY_MAP: Record<GeoAsset['name'], (ask: Ask) => string | null> = {
  'india-states': ({ text, x }) => known(x, indiaStateCode(text)),
  'india-districts': district,
  world: ({ text, x }) => known(x, x.byName.get(placeKey(text))),
};

export function regionResolver(asset: GeoAsset): (place: string) => string | null {
  const x = indexesOf(asset);
  const byText = BY_MAP[asset.name];
  return (place) => {
    const text = String(place ?? '').trim();
    if (!text) return null;
    return known(x, text) ?? known(x, text.toUpperCase()) ?? byText({ text, x });
  };
}
