import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * RX-24: the NIC e-invoice JSON schema (INV-01 v1.1), as published on the
 * IRP sandbox's "Generate IRN" page (einv-apisandbox.nic.in/version1.03/
 * generate-irn.html), vendored verbatim in `nic-einvoice-schema-v1.1.source.txt`
 * (line endings LF).
 *
 * The published text isn't usable as is: it has trailing commas and raw
 * tabs/newlines inside strings (not JSON), its fields sit at the top level
 * instead of under `properties`, arrays are written `[ {item schema} ]`,
 * some types read `"String"` / `" number"`, patterns start with the inline
 * flag `(?i)` (no JavaScript equivalent; every such field also has an
 * `enum`), and a few keys and `required` entries carry stray spaces or name
 * fields that aren't there. {@link nicEinvoiceSchema} repairs exactly those,
 * mechanically, and changes no constraint. Tests validate Luna's payloads
 * against the result (Ajv with `unicodeRegExp: false`: the patterns escape
 * `"` inside classes, which a `u` regexp refuses).
 */
export const NIC_SCHEMA_SOURCE = join(
  __dirname,
  'nic-einvoice-schema-v1.1.source.txt',
);

type Json = unknown;

function repair(node: Json): Json {
  if (Array.isArray(node)) {
    // `[ {schema} ]` as a property definition = an array of that schema.
    if (node.length === 1 && node[0] && typeof node[0] === 'object') {
      return { type: 'array', items: repair(node[0]) };
    }
    return node.map(repair);
  }
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, Json> = {};
  for (const [rawKey, value] of Object.entries(node as Record<string, Json>)) {
    const key = rawKey.trim();
    if (key === 'type' && typeof value === 'string') {
      out.type = value.trim().toLowerCase();
    } else if (key === 'pattern' && typeof value === 'string') {
      out.pattern = value.replace(/^\(\?i\)/, '');
    } else if (key === 'required' && Array.isArray(value)) {
      out.required = value.map((v) => String(v).trim());
    } else if (key === 'properties' && value && typeof value === 'object') {
      const props = Object.fromEntries(
        Object.entries(value as Record<string, Json>).map(([k, v]) => [
          k.trim(),
          repair(v),
        ]),
      ) as Record<string, Json>;
      // A `required` list misplaced among the properties (RefDtls) belongs
      // to the sibling array item that defines those names (PrecDocDtls).
      const stray = props.required;
      if (Array.isArray(stray) && stray.every((n) => typeof n === 'string')) {
        delete props.required;
        for (const sibling of Object.values(props)) {
          const items = (
            sibling as { items?: { properties?: object; required?: string[] } }
          )?.items;
          if (items?.properties && stray.every((n) => n in items.properties!)) {
            items.required = stray as string[];
          }
        }
      }
      out.properties = props;
    } else {
      out[key] = repair(value);
    }
  }
  // Drop `required` names the object doesn't define.
  if (
    Array.isArray(out.required) &&
    out.properties &&
    typeof out.properties === 'object'
  ) {
    const props = out.properties as Record<string, Json>;
    out.required = (out.required as string[]).filter((n) => n in props);
  }
  return out;
}

/** The repaired draft-07 schema of one INV-01 document. */
export function nicEinvoiceSchema(
  source = readFileSync(NIC_SCHEMA_SOURCE, 'utf8'),
) {
  const text = source
    .replace(/"(?:[^"\\]|\\.)*"/g, (s) => s.replace(/[\r\n\t]/g, ' '))
    .replace(/,(\s*[\]}])/g, '$1');
  const raw = JSON.parse(text) as Record<string, Json>;
  const meta = new Set(['$schema', 'Title', 'Description', 'required']);
  const properties: Record<string, Json> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!meta.has(k)) properties[k.trim()] = repair(v);
  }
  return repair({
    $schema: raw.$schema,
    title: raw.Title,
    type: 'object',
    properties,
    required: raw.required,
  }) as Record<string, Json>;
}
