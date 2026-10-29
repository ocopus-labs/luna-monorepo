#!/usr/bin/env node
/**
 * Builds the VIZ-6 map assets (`src/charts/geo/data/*.json`) from their
 * sources. A one-off tool, run by hand when a source changes: it is not part
 * of any build, and `mapshaper` (MPL-2.0, build time only, never shipped) is
 * not a dependency. See docs/legal/india-map-boundary.md for the sources,
 * their licences and how the boundary was checked.
 *
 *   node packages/ui/scripts/build-geo.mjs \
 *     --soi-states   <SOI_States.geojsonl>     (ramSeraph/indian_admin_boundaries, release "states")
 *     --soi-districts <SOI_Districts.geojsonl> (release "districts")
 *     --ne <ne_10m_admin_0_countries_ind.geojson> (Natural Earth 5.1.1, India's point of view)
 *     --work <scratch dir> [--mapshaper <path to mapshaper's bin>]
 *
 * Every input is read as data (never executed). Output: India's states and
 * union territories (ISO 3166-2:IN ids, LGD codes), its districts (LGD
 * codes), and a world map whose India is the same Survey of India outline.
 */
import { execFileSync } from 'node:child_process';
import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(here, '../src/charts/geo/data');

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .join(' ')
    .split(/\s*--/)
    .filter(Boolean)
    .map((a) => {
      const [k, ...v] = a.split(' ');
      return [k, v.join(' ')];
    }),
);
for (const k of ['soi-states', 'soi-districts', 'ne', 'work']) {
  if (!args[k]) throw new Error(`--${k} is required`);
}
const WORK = resolve(args.work);
mkdirSync(WORK, { recursive: true });
mkdirSync(OUT, { recursive: true });

/** State LGD code (Census 2011) → ISO 3166-2:IN (the 2023 codes). */
const ISO_BY_LGD = {
  1: 'IN-JK',
  2: 'IN-HP',
  3: 'IN-PB',
  4: 'IN-CH',
  5: 'IN-UK',
  6: 'IN-HR',
  7: 'IN-DL',
  8: 'IN-RJ',
  9: 'IN-UP',
  10: 'IN-BR',
  11: 'IN-SK',
  12: 'IN-AR',
  13: 'IN-NL',
  14: 'IN-MN',
  15: 'IN-MZ',
  16: 'IN-TR',
  17: 'IN-ML',
  18: 'IN-AS',
  19: 'IN-WB',
  20: 'IN-JH',
  21: 'IN-OD',
  22: 'IN-CG',
  23: 'IN-MP',
  24: 'IN-GJ',
  27: 'IN-MH',
  28: 'IN-AP',
  29: 'IN-KA',
  30: 'IN-GA',
  31: 'IN-LD',
  32: 'IN-KL',
  33: 'IN-TN',
  34: 'IN-PY',
  35: 'IN-AN',
  36: 'IN-TS',
  37: 'IN-LA',
  38: 'IN-DH',
};

/** "NORTH & MIDDLE ANDAMAN" → "North & Middle Andaman" (the source has no mixed case). */
function titleCase(s) {
  return String(s)
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/(^|[\s(&,-])(\p{L})/gu, (_, p, c) => p + c.toUpperCase());
}

/** The inter-state tracts the Survey of India leaves undetermined: drawn, never data. */
function disputedName(raw) {
  const inner = /\((.*)\)?/.exec(String(raw))?.[1] ?? '';
  // The source spells one of them "RĀJATHĀN".
  const plain = inner
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/RAJATHAN/i, 'Rajasthan');
  return titleCase(plain.replace(/\)$/, '').replace(/\s*,\s*/g, ', '));
}

async function readLines(path, map) {
  const features = [];
  for await (const line of createInterface({ input: createReadStream(path) })) {
    if (!line.trim()) continue;
    const f = JSON.parse(line);
    const properties = map(f.properties, features.length);
    if (properties) features.push({ type: 'Feature', properties, geometry: f.geometry });
  }
  return { type: 'FeatureCollection', features };
}

const mapshaperBin = args.mapshaper;
function mapshaper(...cmd) {
  const [file, pre] = mapshaperBin
    ? [process.execPath, [mapshaperBin]]
    : ['npx', ['-y', 'mapshaper@0.6.121']];
  execFileSync(file, [...pre, ...cmd], { stdio: 'inherit', shell: !mapshaperBin });
}

let disputedSeq = 0;
const states = await readLines(args['soi-states'], (p) => {
  if (p.State_LGD === 0) {
    disputedSeq += 1;
    return { id: `IN-X${disputedSeq}`, kind: 'undetermined', name: disputedName(p.STATE) };
  }
  const id = ISO_BY_LGD[p.State_LGD];
  if (!id) throw new Error(`No ISO code for state LGD ${p.State_LGD} (${p.STATE})`);
  return { id, lgd: String(p.State_LGD), name: titleCase(p.STATE_C) };
});
writeFileSync(join(WORK, 'states-in.json'), JSON.stringify(states));

let undeterminedSeq = 0;
const districts = await readLines(args['soi-districts'], (p) => {
  const lgd = p.DISTRICT_L && /^\d+$/.test(p.DISTRICT_L) ? p.DISTRICT_L : null;
  const name = titleCase(p.District_C ?? p.District);
  if (p.State_LGD === 0 || /^DISPUTED/i.test(p.District ?? '')) {
    undeterminedSeq += 1;
    return { id: `X${undeterminedSeq}`, kind: 'undetermined', name: disputedName(p.District) };
  }
  const state = ISO_BY_LGD[p.State_LGD];
  if (!state) throw new Error(`No ISO code for state LGD ${p.State_LGD}`);
  // Mirpur and Muzaffarabad (J&K, as the Survey of India shows them) have no LGD code.
  const id = lgd ?? `${state}-${name.toUpperCase().replace(/[^A-Z]/g, '')}`;
  return { id, ...(lgd ? { lgd } : {}), state, name };
});
writeFileSync(join(WORK, 'districts-in.json'), JSON.stringify(districts));

/**
 * The small UTs keep far more detail (Lakshadweep's islands, Puducherry's
 * four parts, Diu): at the general level they would shrink to specks.
 */
const SMALL = ['IN-LD', 'IN-PY', 'IN-DH', 'IN-CH', 'IN-DL'];
const detail = (field, base) => `${JSON.stringify(SMALL)}.includes(${field}) ? '5%' : '${base}'`;

// States and UTs: Visvalingam (weighted), specks under 0.5 km² dropped first,
// every feature kept however small, ~110 m precision.
mapshaper(
  join(WORK, 'states-in.json'),
  '-filter-islands',
  'min-area=0.5km2',
  '-simplify',
  'weighted',
  'keep-shapes',
  'variable',
  `percentage=${detail('id', '0.35%')}`,
  '-o',
  'format=geojson',
  'precision=0.001',
  'id-field=id',
  join(OUT, 'india-states.json'),
);
// The outline every map of India draws (and the world map's India).
mapshaper(
  join(OUT, 'india-states.json'),
  '-dissolve',
  'copy-fields=',
  '-each',
  "id='IN', name='India'",
  '-o',
  'format=geojson',
  'precision=0.001',
  join(WORK, 'india-outline.json'),
);
// Districts: a second, larger asset.
mapshaper(
  join(WORK, 'districts-in.json'),
  '-filter-islands',
  'min-area=0.5km2',
  '-simplify',
  'weighted',
  'keep-shapes',
  'variable',
  `percentage=${detail('state', '0.5%')}`,
  '-o',
  'format=geojson',
  'precision=0.001',
  'id-field=id',
  join(OUT, 'india-districts.json'),
);
// World: Natural Earth's India point of view, India replaced by the Survey of
// India outline; neighbours are cut back to that outline so nothing overlaps.
mapshaper(
  args.ne,
  '-filter',
  "ADM0_A3 !== 'IND' && ADM0_A3 !== 'ATA'",
  '-each',
  "id = (ISO_A2_EH && ISO_A2_EH !== '-99') ? ISO_A2_EH : ADM0_A3, name = NAME_EN || NAME",
  '-filter-fields',
  'id,name',
  '-simplify',
  'weighted',
  'keep-shapes',
  '0.5%',
  '-erase',
  join(WORK, 'india-outline.json'),
  '-o',
  'format=geojson',
  'precision=0.01',
  join(WORK, 'world-rest.json'),
);
const world = JSON.parse(readFileSync(join(WORK, 'world-rest.json'), 'utf8'));
const outline = JSON.parse(readFileSync(join(WORK, 'india-outline.json'), 'utf8'));
world.features.push({ ...outline.features[0], properties: { id: 'IN', name: 'India' } });
// One feature per code: a country's outlying territories that share its
// ISO code (Coral Sea Islands → AU) join it under the country's own name;
// specks the simplification emptied (Vatican City) are left out (the
// choropleth names any code it can't draw in its note).
const polygons = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);
const size = (g) => JSON.stringify(g).length;
const byId = new Map();
for (const f of world.features) {
  if (!f.geometry) continue;
  const prev = byId.get(f.properties.id);
  if (!prev) {
    byId.set(f.properties.id, f);
    continue;
  }
  const main = size(prev.geometry) >= size(f.geometry) ? prev : f;
  byId.set(f.properties.id, {
    type: 'Feature',
    properties: main.properties,
    geometry: {
      type: 'MultiPolygon',
      coordinates: [...polygons(prev.geometry), ...polygons(f.geometry)],
    },
  });
}
world.features = [...byId.values()].sort((a, b) =>
  String(a.properties.id).localeCompare(String(b.properties.id)),
);
writeFileSync(join(WORK, 'world-merged.json'), JSON.stringify(world));
mapshaper(
  join(WORK, 'world-merged.json'),
  '-o',
  'format=geojson',
  'precision=0.01',
  'id-field=id',
  join(OUT, 'world.json'),
);

for (const f of ['india-states.json', 'india-districts.json', 'world.json']) {
  console.log(f, `${(statSync(join(OUT, f)).size / 1024).toFixed(1)} KB`);
}
