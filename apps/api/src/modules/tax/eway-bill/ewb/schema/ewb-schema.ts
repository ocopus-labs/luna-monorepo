import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * RX-25: the NIC e-way bill bulk JSON schemas, version 1.0.0621, as
 * published in the e-way bill portal's "Bulk Generation Attributes & Tools"
 * (docs.ewaybillgst.gov.in/html/formatdownloadnew.html):
 *
 *  - `EWB_Attributes_new.xlsx`, sheet "Schema" → bulk generation
 *    (`nic-ewb-bulk-schema-v1.0.0621.source.txt`);
 *  - `Veh_Updt_Attributes_new.xlsx`, sheet "Schema" → bulk vehicle update,
 *    Part-B (`nic-ewb-vehicle-update-schema-v1.0.0621.source.txt`);
 *  - `EWB_JSON.json` / `VehicleUpdate_JSON.json`, NIC's sample files.
 *
 * The sheet text is vendored verbatim (first line: the sheet's title). It
 * is valid JSON, but three things in it don't validate what it means, and
 * {@link repair} fixes exactly those, mechanically, changing no constraint:
 *  - `items: [ {schema} ]` is draft-04's tuple form, which checks only the
 *    first bill and the first item; written `items: {schema}` it checks
 *    every one, as the attribute sheet intends;
 *  - `transType` is `"type": "number"` with a string `enum` (`"1"`..`"4"`),
 *    which nothing satisfies; the attribute sheet says Number(1), so the
 *    enum becomes the numbers 1..4;
 *  - the vehicle file's `ewbno` is a number with `maxLength`/`minLength` 12
 *    (string keywords, ignored on a number); it becomes the 12-digit range;
 *  - the vehicle file lists `docNo`/`docDate` as required with a date
 *    pattern, while its attribute sheet makes the transport document
 *    conditional (rail/air only) and NIC's own sample sends `""` for a road
 *    update: an empty `docDate` is accepted, any other value still has to
 *    match the pattern.
 * The `$schema` (draft-04) is dropped: Ajv 8 reads the rest as draft-07.
 * Tests validate Luna's files against the result (Ajv `multipleOfPrecision`
 * so `multipleOf: 0.01` accepts paise).
 */
export const EWB_BULK_SCHEMA_SOURCE = join(
  __dirname,
  'nic-ewb-bulk-schema-v1.0.0621.source.txt',
);
export const EWB_VEHICLE_SCHEMA_SOURCE = join(
  __dirname,
  'nic-ewb-vehicle-update-schema-v1.0.0621.source.txt',
);

type Json = unknown;

function repair(node: Json, vehicleFile = false): Json {
  if (Array.isArray(node)) return node.map((n) => repair(n, vehicleFile));
  if (!node || typeof node !== 'object') return node;
  const src = node as Record<string, Json>;
  const out: Record<string, Json> = {};
  for (const [key, value] of Object.entries(src)) {
    if (key === '$schema') continue;
    if (
      key === 'items' &&
      Array.isArray(value) &&
      value.length === 1 &&
      value[0] &&
      typeof value[0] === 'object'
    ) {
      out.items = repair(value[0], vehicleFile);
    } else {
      out[key] = repair(value, vehicleFile);
    }
  }
  if (
    (out.type === 'number' || out.type === 'integer') &&
    Array.isArray(out.enum) &&
    out.enum.every((v) => typeof v === 'string' && /^\d+$/.test(v))
  ) {
    out.enum = (out.enum as string[]).map(Number);
  }
  if (
    out.type === 'string' &&
    typeof out.pattern === 'string' &&
    out.description === 'Document Date' &&
    src.pattern === '[0-3][0-9]/[0-1][0-9]/[2][0][1-2][0-9]' &&
    vehicleFile
  ) {
    out.pattern = `^$|${out.pattern}`;
  }
  if (
    (out.type === 'number' || out.type === 'integer') &&
    out.maxLength === 12 &&
    out.minLength === 12
  ) {
    delete out.maxLength;
    delete out.minLength;
    out.minimum = 100000000000;
    out.maximum = 999999999999;
  }
  return out;
}

function load(source: string, vehicleFile: boolean): Record<string, Json> {
  // The first line is the sheet's title ("Ewaybill JSON Schema").
  const text = source
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .slice(1)
    .join('\n');
  return repair(JSON.parse(text), vehicleFile) as Record<string, Json>;
}

/** The repaired schema of the bulk-generation file `{ version, billLists }`. */
export function nicEwbBulkSchema(
  source = readFileSync(EWB_BULK_SCHEMA_SOURCE, 'utf8'),
): Record<string, Json> {
  return load(source, false);
}

/** The repaired schema of the bulk vehicle-update file `{ version, userGstin, vehicleUpdts }`. */
export function nicEwbVehicleSchema(
  source = readFileSync(EWB_VEHICLE_SCHEMA_SOURCE, 'utf8'),
): Record<string, Json> {
  return load(source, true);
}
