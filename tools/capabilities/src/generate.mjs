#!/usr/bin/env node
// Capability manifest generator.
//
// Walks apps/api/src/**/*.controller.ts with ts-morph and records, per route,
// the access metadata the API's guards read: @BusinessRoles, @Roles (platform),
// @RequirePermission, @AllowAnonymous, @OptionalAuth, @AllowInactiveBusiness,
// @RequireBusinessFeature (plan = its registry tier), @Throttle, @SkipThrottle /
// @SkipIpThrottle and @HttpCacheTTL. Method-level metadata overrides
// class-level, as Nest's `reflector.getAllAndOverride` does in every guard that
// reads these keys.
//
// Output: packages/domain/generated/capabilities.json (committed; CI diffs it).
// Run: pnpm turbo run capabilities:generate   (or `node src/generate.mjs`).
//
// Role lists are resolved through the type checker, so spreads of shared
// constants (`...AGENT_ROLES`) and `USER_ROLES.MANAGER` property accesses come
// out as the literal role strings the guard compares against.
import { Node, Project, SyntaxKind } from 'ts-morph';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getFeatureBySlug, TIER_ORDER } from '@ocopus/domain';
import { SKIP_ALL_IP_DECORATORS, skipsAllIpTiers } from './skip-throttle.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const apiDir = path.join(repo, 'apps/api');
const outFile = path.join(repo, 'packages/domain/generated/capabilities.json');

const project = new Project({
  tsConfigFilePath: path.join(apiDir, 'tsconfig.json'),
  skipAddingFilesFromTsConfig: true,
});
project.addSourceFilesAtPaths([
  path.join(apiDir, 'src/**/*.controller.ts'),
  path.join(apiDir, 'src/**/*.module.ts'),
  path.join(apiDir, 'src/main.ts'),
]);
const throttleTiersFile = project.addSourceFileAtPath(
  path.join(apiDir, 'src/lib/common/decorators/skip-ip-throttle.decorator.ts'),
);

const rel = (sf) => path.relative(apiDir, sf.getFilePath()).split(path.sep).join('/');
const fail = (node, msg) => {
  throw new Error(`${rel(node.getSourceFile())}:${node.getStartLineNumber()}: ${msg}`);
};

// ── Constant evaluation ───────────────────────────────────────────────────

function declarationOf(identifier) {
  let symbol = identifier.getSymbol();
  if (!symbol) return undefined;
  if (symbol.isAlias()) symbol = symbol.getAliasedSymbol() ?? symbol;
  return symbol.getDeclarations()[0];
}

/** Evaluate a decorator argument to plain JSON (strings, numbers, arrays, objects). */
function evaluate(node) {
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) {
    return node.getLiteralValue();
  }
  if (Node.isNumericLiteral(node)) return Number(node.getText().replace(/_/g, ''));
  // `@BusinessRoles(...AGENT_ROLES)`: the caller flattens the array.
  if (Node.isSpreadElement(node)) return evaluate(node.getExpression());
  if (node.getKind() === SyntaxKind.TrueKeyword) return true;
  if (node.getKind() === SyntaxKind.FalseKeyword) return false;
  if (
    Node.isAsExpression(node) ||
    Node.isSatisfiesExpression(node) ||
    Node.isParenthesizedExpression(node) ||
    Node.isTypeAssertion(node)
  ) {
    return evaluate(node.getExpression());
  }
  if (Node.isArrayLiteralExpression(node)) {
    return node.getElements().flatMap((el) => {
      if (Node.isSpreadElement(el)) return evaluate(el.getExpression());
      return [evaluate(el)];
    });
  }
  if (Node.isObjectLiteralExpression(node)) {
    const obj = {};
    for (const prop of node.getProperties()) {
      // `{ ...PAYMENT_WRITE_THROTTLE, when: carriesSettle }`: merge the
      // spread object's members in source order, as the runtime does.
      if (Node.isSpreadAssignment(prop)) {
        const spread = evaluate(prop.getExpression());
        if (typeof spread !== 'object' || spread === null || Array.isArray(spread)) {
          fail(prop, `spread of a non-object in ${prop.getText()}`);
        }
        Object.assign(obj, spread);
        continue;
      }
      if (!Node.isPropertyAssignment(prop)) fail(prop, 'unsupported object member');
      obj[prop.getName().replace(/^['"]|['"]$/g, '')] = evaluate(prop.getInitializerOrThrow());
    }
    return obj;
  }
  if (Node.isBinaryExpression(node)) {
    const l = evaluate(node.getLeft());
    const r = evaluate(node.getRight());
    switch (node.getOperatorToken().getKind()) {
      case SyntaxKind.AsteriskToken: return l * r;
      case SyntaxKind.PlusToken: return l + r;
      case SyntaxKind.MinusToken: return l - r;
      case SyntaxKind.SlashToken: return l / r;
      default: fail(node, `unsupported operator in ${node.getText()}`);
    }
  }
  // Literal types first: `USER_ROLES.MANAGER` (as const) is the type 'manager'.
  const type = node.getType();
  if (type.isStringLiteral() || type.isNumberLiteral()) return type.getLiteralValue();
  if (Node.isIdentifier(node) || Node.isPropertyAccessExpression(node)) {
    const target = Node.isIdentifier(node) ? node : node.getNameNode();
    const decl = declarationOf(target);
    if (decl && Node.isVariableDeclaration(decl) && decl.getInitializer()) {
      return evaluate(decl.getInitializerOrThrow());
    }
    if (decl && Node.isPropertyAssignment(decl)) return evaluate(decl.getInitializerOrThrow());
    // A reference to a named function (e.g. an `@ActorThrottle` `when`
    // predicate): code can't go in JSON, so the manifest records its name.
    if (decl && Node.isFunctionDeclaration(decl) && decl.getName()) return decl.getName();
  }
  // A call whose value depends on the environment (e.g. an e2e-only throttle
  // override): the function documents its production value with
  // `@manifestValue <JSON literal>`, which is what the manifest records, or
  // with `@manifestArg <n>`: the manifest records its n-th argument (e.g. a
  // guest burst limit that is larger for device-less requests, QA-7).
  if (Node.isCallExpression(node)) {
    const callee = node.getExpression();
    const decl = Node.isIdentifier(callee) ? declarationOf(callee) : null;
    const tags =
      decl && Node.isFunctionDeclaration(decl)
        ? decl.getJsDocs().flatMap((d) => d.getTags())
        : [];
    const value = tags.find((t) => t.getTagName() === 'manifestValue');
    if (value) return JSON.parse(String(value.getCommentText() ?? '').trim());
    const arg = tags.find((t) => t.getTagName() === 'manifestArg');
    if (arg) {
      const index = Number(String(arg.getCommentText() ?? '').trim());
      const argNode = node.getArguments()[index];
      if (!argNode) fail(node, `no argument ${index} for @manifestArg`);
      return evaluate(argNode);
    }
  }
  // A readonly tuple of literals typed by annotation only.
  if (type.isTuple()) {
    const values = type.getTupleElements().map((t) => t.getLiteralValue());
    if (values.every((v) => v !== undefined)) return values;
  }
  return fail(node, `cannot evaluate ${node.getText()}`);
}

// ── Module graph: which controllers are actually mounted ──────────────────

const modules = new Map(); // class name -> { imports: string[], controllers: string[] }
for (const sf of project.getSourceFiles()) {
  for (const cls of sf.getClasses()) {
    const deco = cls.getDecorator('Module');
    if (!deco) continue;
    const arg = deco.getArguments()[0];
    const entry = { imports: [], controllers: [] };
    if (arg && Node.isObjectLiteralExpression(arg)) {
      for (const key of ['imports', 'controllers']) {
        const prop = arg.getProperty(key);
        if (!prop || !Node.isPropertyAssignment(prop)) continue;
        for (const id of prop.getInitializerOrThrow().getDescendantsOfKind(SyntaxKind.Identifier)) {
          const name = id.getText();
          if (key === 'imports' ? /Module$/.test(name) : /Controller$/.test(name)) {
            entry[key].push(name);
          }
        }
      }
    }
    modules.set(cls.getName(), entry);
  }
}
const mountedControllers = new Set();
{
  const seen = new Set();
  const queue = ['AppModule'];
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name) || !modules.has(name)) continue;
    seen.add(name);
    const m = modules.get(name);
    m.controllers.forEach((c) => mountedControllers.add(c));
    queue.push(...m.imports);
  }
}

// ── Global prefix and its exclusions (main.ts) ────────────────────────────

const main = project.getSourceFileOrThrow(path.join(apiDir, 'src/main.ts'));
const prefixCall = main
  .getDescendantsOfKind(SyntaxKind.CallExpression)
  .find((c) => c.getExpression().getText().endsWith('.setGlobalPrefix'));
if (!prefixCall) throw new Error('main.ts: setGlobalPrefix not found');
const globalPrefix = evaluate(prefixCall.getArguments()[0]);
const prefixOptions = prefixCall.getArguments()[1] ? evaluate(prefixCall.getArguments()[1]) : {};
const exclusions = (prefixOptions.exclude ?? []).map((p) => {
  if (typeof p !== 'string') throw new Error('main.ts: only string prefix exclusions are supported');
  // Wildcards: path-to-regexp v8's `/{*name}` is optional (it also matches
  // the bare prefix); the legacy `(.*)` matches anything after the prefix.
  const body = p
    .replace(/^\//, '')
    .split(/(\/\{\*[A-Za-z_]\w*\}|\(\.\*\))/)
    .map((s, i) => {
      if (i % 2 === 1) return s === '(.*)' ? '.*' : '(?:/.*)?';
      return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:[A-Za-z_]\w*/g, '[^/]+');
    })
    .join('');
  return { pattern: p, re: new RegExp(`^${body}$`) };
});

// ── Controllers ───────────────────────────────────────────────────────────

/** The global per-IP throttler tier names, from `IP_THROTTLE_TIERS` (the list AppModule registers). */
let tierNamesCache;
function ipTierNames() {
  if (!tierNamesCache) {
    const decl = throttleTiersFile.getVariableDeclarationOrThrow('IP_THROTTLE_TIERS');
    tierNamesCache = evaluate(decl.getInitializerOrThrow()).map((t) => t.name);
  }
  return tierNamesCache;
}

const HTTP = { Get: 'GET', Post: 'POST', Put: 'PUT', Patch: 'PATCH', Delete: 'DELETE', All: 'ALL', Options: 'OPTIONS', Head: 'HEAD' };

/** The access metadata one decorator list (class or method) sets. */
function readMeta(decorators) {
  const meta = {};
  for (const d of decorators) {
    const name = d.getName();
    const args = d.getArguments();
    const all = () => args.flatMap((a) => [evaluate(a)].flat());
    switch (name) {
      case 'BusinessRoles': meta.roles = all(); break;
      case 'Roles': meta.platformRoles = all(); break;
      case 'RequirePermission': meta.permissions = all(); break;
      case 'AllowAnonymous': meta.public = true; break;
      case 'OptionalAuth': meta.optionalAuth = true; break;
      case 'AllowInactiveBusiness': meta.allowInactiveBusiness = true; break;
      case 'AllowGraceWrites': meta.allowGraceWrites = true; break;
      case 'RequireBusinessFeature': meta.features = all(); break;
      case 'Throttle': meta.throttle = evaluate(args[0]); break;
      // `skipThrottle` = every per-IP tier skipped. A bare `@SkipThrottle()`
      // skips only a tier named `default`, i.e. none of ours (#343).
      case 'SkipThrottle':
        meta.skipThrottle = skipsAllIpTiers(args.length ? evaluate(args[0]) : undefined, ipTierNames());
        break;
      case 'ActorThrottle': meta.actorThrottle = evaluate(args[0]); break;
      case 'HttpCacheTTL': meta.cacheTtlSeconds = evaluate(args[0]); break;
      default:
        if (SKIP_ALL_IP_DECORATORS.has(name)) meta.skipThrottle = true;
        break;
    }
  }
  // A plan grants, a toggle enables (D7): a route whose every feature needs a
  // tier above FREE is plan-gated on the cheapest of them (registry slug).
  if (meta.features?.length) {
    const tiered = meta.features
      .map((slug) => ({ slug, tier: getFeatureBySlug(slug)?.minimumTier ?? 'FREE' }))
      .sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier]);
    if (tiered.length && tiered[0].tier !== 'FREE') meta.plan = tiered[0].slug;
  }
  return meta;
}

function joinPath(...parts) {
  return ('/' + parts.filter((p) => p !== undefined && p !== '').join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
}

const routes = [];
for (const sf of project.getSourceFiles()) {
  if (!sf.getFilePath().endsWith('.controller.ts')) continue;
  for (const cls of sf.getClasses()) {
    const ctrl = cls.getDecorator('Controller');
    if (!ctrl) continue;
    const ctrlArg = ctrl.getArguments()[0];
    let ctrlPath = '';
    if (ctrlArg) {
      const v = evaluate(ctrlArg);
      ctrlPath = typeof v === 'string' ? v : v.path ?? '';
    }
    const classMeta = readMeta(cls.getDecorators());
    for (const method of cls.getMethods()) {
      for (const d of method.getDecorators()) {
        const verb = HTTP[d.getName()];
        if (!verb) continue;
        const sub = d.getArguments()[0] ? evaluate(d.getArguments()[0]) : '';
        for (const subPath of [sub].flat()) {
          const routePath = joinPath(ctrlPath, subPath);
          const excluded = exclusions.some((e) => e.re.test(routePath.slice(1)));
          const m = { ...classMeta, ...readMeta(method.getDecorators()) };
          routes.push({
            method: verb,
            path: excluded ? routePath : joinPath(globalPrefix, routePath),
            routePath,
            controller: cls.getName(),
            handler: method.getName(),
            file: rel(sf),
            mounted: mountedControllers.has(cls.getName()),
            public: m.public ?? false,
            optionalAuth: m.optionalAuth ?? false,
            // `null` = no @BusinessRoles: any member (BusinessAccessGuard) or any
            // signed-in user. A list is an exact match, not a hierarchy.
            roles: m.roles ?? null,
            platformRoles: m.platformRoles ?? null,
            permissions: m.permissions ?? null,
            features: m.features ?? [],
            plan: m.plan ?? null,
            allowInactiveBusiness: m.allowInactiveBusiness ?? false,
            allowGraceWrites: m.allowGraceWrites ?? false,
            throttle: m.throttle ?? null,
            skipThrottle: m.skipThrottle ?? false,
            // Per signed-in user + business limits (`@ActorThrottle`), on top of
            // the per-IP ones. Only present where set.
            ...(m.actorThrottle && { actorThrottle: m.actorThrottle }),
            cacheTtlSeconds: m.cacheTtlSeconds ?? null,
          });
        }
      }
    }
  }
}

routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
const seen = new Set();
for (const r of routes) {
  const key = `${r.method} ${r.path}`;
  if (seen.has(key) && r.mounted) throw new Error(`duplicate route ${key}`);
  seen.add(key);
}

const manifest = {
  $comment:
    'Generated by tools/capabilities (pnpm turbo run capabilities:generate) from apps/api controllers. Do not edit.',
  globalPrefix,
  prefixExclusions: exclusions.map((e) => e.pattern),
  routeCount: routes.length,
  routes,
};
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(manifest, null, 2) + '\n');
console.log(
  `capabilities: ${routes.length} routes (${routes.filter((r) => r.mounted).length} mounted) -> ${path.relative(repo, outFile)}`,
);
