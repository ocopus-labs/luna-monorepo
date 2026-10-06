#!/usr/bin/env node
// Contract coverage: does packages/contract/openapi.json cover every mounted
// route in the capability manifest, and how much of it is typed?
//
//   node src/contract-coverage.mjs            report; exit 1 on a missing route
//   node src/contract-coverage.mjs --json     machine-readable report
//
// Nothing is excluded: webhooks, health and MCP are Nest controllers and
// appear in the spec. Better Auth (/api/auth/*, /api/customer-auth/*) is
// mounted on Express outside Nest, so it is in neither the manifest nor the
// spec; its client is Better Auth's own.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(repo, p), 'utf8'));
const manifest = read('packages/domain/generated/capabilities.json');
const spec = read('packages/contract/openapi.json');

const toOpenApi = (p) => p.replace(/:([A-Za-z_]\w*)/g, '{$1}');
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'];

const specOps = new Map();
for (const [p, item] of Object.entries(spec.paths)) {
  for (const m of METHODS) if (item[m]) specOps.set(`${m.toUpperCase()} ${p}`, item[m]);
}

const routes = manifest.routes.filter((r) => r.mounted);
const missing = routes.filter((r) => !specOps.has(`${r.method} ${toOpenApi(r.path)}`));
const extra = [...specOps.keys()].filter(
  (k) => !routes.some((r) => `${r.method} ${toOpenApi(r.path)}` === k),
);

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const isTypedSchema = (s) =>
  !!s && (s.$ref || (s.type && s.type !== 'object') || s.properties || s.items || s.oneOf || s.allOf);

const bodies = { typed: [], untyped: [], none: [] };
const responses = { typed: [], untyped: [] };
for (const [key, op] of specOps) {
  const [method] = key.split(' ');
  const content = op.requestBody?.content ?? {};
  const schema = Object.values(content)[0]?.schema;
  if (op.requestBody) (isTypedSchema(schema) ? bodies.typed : bodies.untyped).push(key);
  else if (BODY_METHODS.has(method)) bodies.none.push(key);
  const ok = Object.entries(op.responses ?? {}).filter(([code]) => code.startsWith('2'));
  const typed = ok.some(([, r]) => isTypedSchema(Object.values(r.content ?? {})[0]?.schema));
  (typed ? responses.typed : responses.untyped).push(key);
}

const report = {
  manifestRoutes: routes.length,
  specOperations: specOps.size,
  specPaths: Object.keys(spec.paths).length,
  missingFromSpec: missing.map((r) => `${r.method} ${r.path}`),
  notInManifest: extra,
  requestBodies: {
    typed: bodies.typed.length,
    untyped: bodies.untyped.length,
    untypedList: bodies.untyped,
    bodylessWrites: bodies.none.length,
  },
  responses: {
    typed: responses.typed.length,
    untyped: responses.untyped.length,
    typedList: responses.typed,
  },
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(
    `spec: ${report.specPaths} paths / ${report.specOperations} operations; manifest: ${report.manifestRoutes} mounted routes`,
  );
  console.log(`missing from spec: ${missing.length}; in spec but not manifest: ${extra.length}`);
  console.log(
    `request bodies: ${bodies.typed.length} typed, ${bodies.untyped.length} untyped, ${bodies.none.length} writes with no body`,
  );
  console.log(`2xx responses: ${responses.typed.length} typed, ${responses.untyped.length} untyped`);
  if (bodies.untyped.length) console.log('untyped bodies:\n  ' + bodies.untyped.join('\n  '));
  if (missing.length || extra.length) {
    console.log({ missing: report.missingFromSpec, extra });
  }
}
process.exit(missing.length || extra.length ? 1 : 0);
