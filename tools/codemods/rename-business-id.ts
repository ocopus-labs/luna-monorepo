/**
 * FND-1 codemod: `restaurantId` → `businessId`, `model Restaurant` → `model Business`
 * at the Prisma/TypeScript level. It never renames database objects. Before
 * FND-1b the schema kept `@map("restaurant_id")` / `@@map("restaurants")`;
 * once the schema says `@@map("businesses")` (FND-1b, physical rename) a
 * rebased branch's new `@map("restaurant_id")` becomes `@map("business_id")`
 * too, and its raw SQL needs the same rename by hand (grep `restaurant_id`).
 *
 * Run from the repo root (re-runnable; a second run is a no-op):
 *
 *   pnpm --filter @ocopus/tool-codemods rename-business-id            # schema + code
 *   pnpm --filter @ocopus/tool-codemods rename-business-id -- --dry   # report only
 *   pnpm --filter api db:generate                                     # regenerate the client
 *
 * Open branches: rebase onto the FND-1 merge, run the two commands above, then
 * `pnpm --filter api typecheck` and fix what is left by hand. The code pass
 * resolves names against whatever Prisma client is generated; on a rebased
 * branch that is already the renamed client, which the rules below handle
 * (a key the contextual type knows as `businessId` is renamed).
 *
 * What it renames (in apps/api/{src,test,scripts} and apps/api/prisma/*.ts):
 *  - identifiers containing `restaurantId` / `RestaurantId` (locals, params,
 *    functions, properties, Prisma compound keys like `restaurantId_tableNumber`);
 *  - the Prisma relation key `restaurant` → `business` (property positions
 *    only; local variables named `restaurant` are left alone). `User.ownedRestaurants`
 *    keeps its name: the admin API returns it as is;
 *  - Prisma types `Restaurant*` / `*Restaurant*Input` → `Business*`;
 *  - `'restaurantId'` string literals in `by:` / `distinct:` arrays and in
 *    `Pick`/`Omit`/indexed-access type arguments over renamed types.
 *
 * What it never renames (wire and stored contracts):
 *  - any other string literal: raw SQL, Razorpay `notes.restaurant_id`, audit
 *    `details` keys, cache keys, route params like `@Param('restaurantId')`;
 *  - properties declared in DTO files (`dto/` or `*.dto.ts`) or decorated with
 *    `@ApiProperty*` — response DTOs keep `restaurantId` until FND-2, and
 *    serializers map `restaurantId: row.businessId`;
 *  - properties of queue job payloads (`src/lib/queues/**`,
 *    `modules/notification/sms-job.ts`, types named `*JobData` / `*Job`);
 *  - keys of object literals whose contextual type is JSON-like (index
 *    signature, `Prisma.InputJsonValue`, `Record<string, unknown>`): those are
 *    stored payloads (outbox rows, audit details, metadata columns);
 *  - property reads on index-signature types (reading stored JSON).
 * A shorthand `{ restaurantId }` that must keep its key becomes
 * `{ restaurantId: businessId }`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Project, ts } from 'ts-morph';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const apiDir = path.join(repo, 'apps/api');
const DRY = process.argv.includes('--dry');
const VERBOSE = process.argv.includes('--verbose');
const SKIP_SCHEMA = process.argv.includes('--skip-schema');
const SKIP_CODE = process.argv.includes('--skip-code');

// ── 1. schema.prisma ───────────────────────────────────────────────────────

function renameSchema(): number {
  const file = path.join(apiDir, 'prisma/schema.prisma');
  const before = fs.readFileSync(file, 'utf8');
  let changes = 0;
  const out = before.split('\n').map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//')) {
      // doc comments are copied into the client's JSDoc; keep field names current
      const next = line.replace(/\brestaurantId\b/g, 'businessId');
      if (next !== line) changes++;
      return next;
    }
    let next = line;
    next = next.replace(/^model Restaurant \{/, 'model Business {');
    // field declarations
    next = next.replace(/^(\s+)restaurantId(\s+)/, '$1businessId$2');
    next = next.replace(/^(\s+)restaurant(\s+)Restaurant\b/, '$1business$2Business');
    // field types: Restaurant / Restaurant? / Restaurant[] (code part only, not the comment)
    const [code, ...rest] = splitComment(next);
    let code2 = code.replace(/(\s)Restaurant(\?|\[\])?(?=\s|$)/g, '$1Business$2');
    // field lists: fields: [...], references: [...], @@index([...]), @@unique, @@id
    code2 = code2.replace(/\brestaurantId\b/g, 'businessId');
    next = rest.length ? code2 + rest.join('') : code2;
    if (next !== line) changes++;
    return next;
  });
  let text = out.join('\n');
  // every renamed scalar must keep its column name
  for (const l of text.split('\n')) {
    if (/^\s+businessId\s/.test(l) && !/@map\("/.test(l)) {
      throw new Error(`businessId field without @map: ${l.trim()}`);
    }
  }
  const tableMap = /model Business \{[\s\S]*?@@map\("(restaurants|businesses)"\)[\s\S]*?\n\}/.exec(text);
  if (!tableMap) {
    throw new Error('model Business must keep @@map("restaurants") or @@map("businesses")');
  }
  // FND-1b: after the physical rename every tenant column is `business_id`.
  if (tableMap[1] === 'businesses') {
    const stale = text.match(/@map\("restaurant_id"\)/g)?.length ?? 0;
    if (stale > 0) {
      text = text.replace(/@map\("restaurant_id"\)/g, '@map("business_id")');
      changes += stale;
    }
  }
  if (!DRY && text !== before) fs.writeFileSync(file, text);
  return changes;
}

/** Splits `code // comment` so the comment is left untouched. */
function splitComment(line: string): string[] {
  let inStr = false;
  for (let i = 0; i < line.length - 1; i++) {
    const c = line[i];
    if (c === '"') inStr = !inStr;
    if (!inStr && c === '/' && line[i + 1] === '/') return [line.slice(0, i), line.slice(i)];
  }
  return [line];
}

// ── 2. TypeScript ──────────────────────────────────────────────────────────

const SCOPE = [/^src\//, /^test\//, /^scripts\//, /^prisma\/[^/]+\.ts$/];

/** Names that are renamed (outside the Prisma-type rule). */
function renamedText(name: string): string | null {
  if (name === 'restaurant') return 'business';
  if (/restaurantId|RestaurantId/.test(name)) {
    return name.replace(/restaurantId/g, 'businessId').replace(/RestaurantId/g, 'BusinessId');
  }
  return null;
}

/** Prisma generated type names (`Restaurant`, `RestaurantWhereInput`, `OrderCreateWithoutRestaurantInput`). */
function prismaTypeRename(name: string): string | null {
  if (!/Restaurant/.test(name) || name === 'RestaurantStatus') return null;
  // `User.ownedRestaurants` keeps its name, so do the types derived from it
  return name
    .replace(/OwnedRestaurants/g, '\u0000')
    .replace(/Restaurants/g, 'Businesses')
    .replace(/Restaurant/g, 'Business')
    .replace(/\u0000/g, 'OwnedRestaurants');
}

function isPrismaClientFile(fileName: string): boolean {
  const f = fileName.replace(/\\/g, '/');
  return f.includes('/.prisma/client/') || f.includes('/@prisma/client/') || f.includes('/prisma/generated/');
}

function rel(fileName: string): string {
  return path.relative(apiDir, fileName).replace(/\\/g, '/');
}

function inScope(fileName: string): boolean {
  const r = rel(fileName);
  return !r.startsWith('..') && SCOPE.some((re) => re.test(r));
}

function hasApiPropertyDecorator(node: ts.Node): boolean {
  const mods = ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : [];
  return mods.some((d) => /^Api(Response)?Property/.test(d.expression.getText().replace(/\(.*$/s, '')));
}

/** Declarations whose property names are a wire or stored contract. */
function isKeptDecl(decl: ts.Declaration): boolean {
  const sf = decl.getSourceFile();
  if (isPrismaClientFile(sf.fileName)) return false;
  if (!inScope(sf.fileName)) return true; // other packages (@ocopus/domain …) and libraries
  const r = rel(sf.fileName);
  if (/(^|\/)dto\//.test(r) || /\.dto\.ts$/.test(r)) return true;
  if (/^src\/lib\/queues\//.test(r) || r === 'src/modules/notification/sms-job.ts') return true;
  if (hasApiPropertyDecorator(decl)) return true;
  // owner type name: interface X { … } / type X = { … } / class X { … }
  let p: ts.Node | undefined = decl.parent;
  while (p && !ts.isSourceFile(p)) {
    if ((ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isClassDeclaration(p)) && p.name) {
      if (/(JobData|Job|JobPayload)$/.test(p.name.text)) return true;
      break;
    }
    p = p.parent;
  }
  return false;
}

type Verdict = { rename: boolean; why: string };

function main() {
  if (!SKIP_SCHEMA) {
    const n = renameSchema();
    console.log(`schema.prisma: ${n} line(s) ${DRY ? 'would change' : 'changed'}`);
  }
  if (SKIP_CODE) return;
  // A second pass collapses the `businessId: businessId` pairs the first one
  // leaves behind; a third finding work means something is not converging.
  for (let pass = 1; pass <= 3; pass++) {
    const n = codePass(pass);
    if (n === 0 || DRY) break;
    if (pass === 3) throw new Error('codemod did not converge');
  }
}

function codePass(pass: number): number {
  const project = new Project({ tsConfigFilePath: path.join(apiDir, 'tsconfig.json') });
  // specs checked by tsconfig.outbox.json (excluded from the main program)
  for (const f of [
    'src/modules/sync/sync-outbox-fuzz.spec.ts',
    'test/offline-outbox.e2e-spec.ts',
    'test/offline-drill.e2e-spec.ts',
    'test/android-drain.e2e-spec.ts',
    'test/lan-hub.e2e-spec.ts',
  ]) {
    const full = path.join(apiDir, f);
    if (fs.existsSync(full) && !project.getSourceFile(full)) project.addSourceFileAtPath(full);
  }
  const program = project.getProgram().compilerObject;
  const checker = program.getTypeChecker();

  const stats: Record<string, number> = {};
  const review: string[] = [];
  const keptFrom: Record<string, number> = {};
  const bump = (k: string) => (stats[k] = (stats[k] ?? 0) + 1);
  let filesChanged = 0;
  let edits = 0;

  const declsOfProp = (type: ts.Type | undefined, name: string): ts.Declaration[] | null => {
    if (!type) return null;
    const parts = type.isUnion() ? type.types : [type];
    const out: ts.Declaration[] = [];
    let found = false;
    for (const t of parts) {
      const nn = checker.getNonNullableType(t);
      const p = checker.getPropertyOfType(nn, name) ?? checker.getPropertyOfType(checker.getApparentType(nn), name);
      if (p) {
        found = true;
        out.push(...(p.declarations ?? []));
      }
    }
    return found ? out : null;
  };

  const hasIndexSig = (type: ts.Type | undefined): boolean => {
    if (!type) return false;
    const parts = type.isUnion() ? type.types : [type];
    return parts.some((t) => {
      if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
      return !!checker.getIndexInfoOfType(checker.getNonNullableType(t), ts.IndexKind.String);
    });
  };

  const classify = (decls: ts.Declaration[]): Verdict => {
    const kept = decls.filter(isKeptDecl);
    if (kept.length) {
      const where = rel(kept[0].getSourceFile().fileName);
      return { rename: false, why: `kept-decl:${where}` };
    }
    return { rename: true, why: 'decl' };
  };

  for (const sfw of project.getSourceFiles()) {
    const sf = sfw.compilerNode;
    if (!inScope(sf.fileName)) continue;
    const text = sf.text;
    if (!/[Rr]estaurant|\bbusinessIds?: businessIds?\b/.test(text)) continue;
    const isTest = /\.(spec|e2e-spec)\.ts$/.test(sf.fileName) || rel(sf.fileName).startsWith('test/');
    const fileEdits: { start: number; end: number; text: string }[] = [];
    const where = (n: ts.Node) => {
      const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
      return `${rel(sf.fileName)}:${line + 1}`;
    };
    const note = (n: ts.Node, msg: string) => review.push(`${where(n)}  ${msg}`);

    /**
     * A hand-kept wire name: a `// wire name …` comment leading the property,
     * or any enclosing node up to the statement, keeps every key under it.
     * This is how a re-run leaves the FND-1 serializer fixes alone.
     */
    const isWireKept = (id: ts.Node): boolean => {
      for (let n: ts.Node | undefined = id; n && !ts.isSourceFile(n); n = n.parent) {
        const ranges = ts.getLeadingCommentRanges(text, n.getFullStart()) ?? [];
        if (ranges.some((r) => /wire names?\b/.test(text.slice(r.pos, r.end)))) return true;
        if (ts.isStatement(n) || ts.isClassElement(n)) break;
      }
      return false;
    };

    /** Verdict for a property-name position. */
    const propVerdict = (id: ts.Identifier, newName: string): Verdict => {
      const name = id.text;
      const parent = id.parent;
      if (isWireKept(id)) return { rename: false, why: 'wire-note' };
      // declarations
      if (
        (ts.isPropertySignature(parent) ||
          ts.isPropertyDeclaration(parent) ||
          ts.isMethodDeclaration(parent) ||
          ts.isMethodSignature(parent) ||
          ts.isGetAccessorDeclaration(parent) ||
          ts.isSetAccessorDeclaration(parent) ||
          ts.isParameter(parent)) &&
        parent.name === id &&
        !ts.isObjectLiteralExpression(parent.parent)
      ) {
        return isKeptDecl(parent) ? { rename: false, why: 'kept-decl' } : { rename: true, why: 'decl' };
      }
      // obj.restaurantId
      if (ts.isPropertyAccessExpression(parent) && parent.name === id) {
        const sym = checker.getSymbolAtLocation(id);
        if (sym?.declarations?.length) return classify(sym.declarations);
        const objType = checker.getTypeAtLocation(parent.expression);
        if (declsOfProp(objType, newName)) return { rename: true, why: 'target-has-new-name' };
        // `any`: in this codebase that is a Prisma row or `req.businessUser` almost always
        if (objType.flags & ts.TypeFlags.Any) return { rename: true, why: 'any' };
        // test fakes keep rows in Record<string, unknown> stores (`row.restaurantId`); a
        // `.restaurant` there is usually a business-type map (`LABELS.restaurant`)
        if (hasIndexSig(objType))
          return isTest && name !== 'restaurant'
            ? { rename: true, why: 'test-index' }
            : { rename: false, why: 'index-signature' };
        return { rename: true, why: 'unresolved' };
      }
      // { restaurantId: … } / { restaurantId }
      if ((ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) && parent.name === id) {
        const obj = parent.parent as ts.ObjectLiteralExpression;
        const ctx = checker.getContextualType(obj);
        if (!ctx) return { rename: true, why: 'no-context' };
        const decls = declsOfProp(ctx, name);
        if (decls) return classify(decls);
        if (declsOfProp(ctx, newName)) return { rename: true, why: 'target-has-new-name' };
        if (ctx.flags & ts.TypeFlags.Any) return { rename: true, why: 'any-context' };
        if (hasIndexSig(ctx)) return isTest ? { rename: true, why: 'test-json' } : { rename: false, why: 'json-context' };
        return { rename: true, why: 'context-lacks-prop' };
      }
      // const { restaurantId } = x / { restaurantId: rid } = x
      if (ts.isBindingElement(parent) && ts.isObjectBindingPattern(parent.parent)) {
        const t = checker.getTypeAtLocation(parent.parent);
        const decls = declsOfProp(t, name);
        if (decls) return classify(decls);
        if (declsOfProp(t, newName)) return { rename: true, why: 'target-has-new-name' };
        if (hasIndexSig(t) && !(t.flags & ts.TypeFlags.Any))
          return isTest ? { rename: true, why: 'test-index' } : { rename: false, why: 'index-signature' };
        return { rename: true, why: 'unresolved-binding' };
      }
      return { rename: true, why: 'other' };
    };

    const isPropertyNamePosition = (id: ts.Identifier): boolean => {
      const p = id.parent;
      if (ts.isPropertyAccessExpression(p) && p.name === id) return true;
      if ((ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name === id) return true;
      if (
        (ts.isPropertySignature(p) ||
          ts.isPropertyDeclaration(p) ||
          ts.isMethodDeclaration(p) ||
          ts.isMethodSignature(p) ||
          ts.isGetAccessorDeclaration(p) ||
          ts.isSetAccessorDeclaration(p)) &&
        p.name === id
      )
        return true;
      if (ts.isParameter(p) && p.name === id && ts.getModifiers(p)?.some((m) => isParamPropModifier(m.kind))) return true;
      if (ts.isBindingElement(p) && ts.isObjectBindingPattern(p.parent)) {
        if (p.propertyName === id) return true;
        if (!p.propertyName && p.name === id) return true; // shorthand binding (key + local)
      }
      return false;
    };

    const visit = (node: ts.Node) => {
      // `businessId: businessId` → `businessId`
      if (
        ts.isPropertyAssignment(node) &&
        ts.isIdentifier(node.name) &&
        /^businessIds?$/.test(node.name.text) &&
        ts.isIdentifier(node.initializer) &&
        node.initializer.text === node.name.text
      ) {
        fileEdits.push({ start: node.getStart(sf), end: node.getEnd(), text: node.name.text });
        bump('collapse-shorthand');
        return;
      }
      if (ts.isIdentifier(node)) handleIdentifier(node);
      else if (ts.isStringLiteral(node)) handleString(node);
      ts.forEachChild(node, visit);
    };

    const handleIdentifier = (id: ts.Identifier) => {
      const name = id.text;
      if (!/[Rr]estaurant/.test(name)) return;
      const start = id.getStart(sf);
      const end = id.getEnd();

      // Prisma types: Restaurant, Prisma.RestaurantWhereInput, imports from @prisma/client
      const pt = prismaTypeRename(name);
      if (pt && !renamedText(name)) {
        if (isPrismaTypeRef(id)) {
          fileEdits.push({ start, end, text: pt });
          bump('prisma-type');
        }
        return;
      }

      const newName = renamedText(name);
      if (!newName) return;

      if (!isPropertyNamePosition(id)) {
        // locals: variables, params, functions, imports. `restaurant` locals stay.
        if (name === 'restaurant') return;
        fileEdits.push({ start, end, text: newName });
        bump('local');
        return;
      }

      const v = propVerdict(id, newName);
      const keyText = v.rename ? newName : name;
      bump(`prop:${v.rename ? 'rename' : 'keep'}:${v.why.replace(/:.*/, '')}`);
      if (v.why.startsWith('kept-decl:')) keptFrom[v.why.slice(10)] = (keptFrom[v.why.slice(10)] ?? 0) + 1;
      if (!isTest && ['any', 'no-context', 'unresolved', 'unresolved-binding', 'context-lacks-prop', 'any-context', 'any-relation', 'index-signature', 'json-context'].includes(v.why)) {
        note(id, `${name} → ${v.rename ? newName : '(kept)'} [${v.why}]`);
      }
      const p = id.parent;
      // shorthand { restaurantId } — key and value
      if (ts.isShorthandPropertyAssignment(p)) {
        const valueText = name === 'restaurant' ? name : newName;
        fileEdits.push({ start, end, text: keyText === valueText ? keyText : `${keyText}: ${valueText}` });
        return;
      }
      // shorthand binding { restaurantId } = x — key and local
      if (ts.isBindingElement(p) && !p.propertyName && p.name === id) {
        const localText = name === 'restaurant' ? name : newName;
        fileEdits.push({ start, end, text: keyText === localText ? keyText : `${keyText}: ${localText}` });
        return;
      }
      if (v.rename) fileEdits.push({ start, end, text: newName });
    };

    const isPrismaTypeRef = (id: ts.Identifier): boolean => {
      // import { Restaurant } from '@prisma/client'
      const imp = findAncestor(id, ts.isImportDeclaration);
      if (imp && ts.isStringLiteral(imp.moduleSpecifier)) return /^@prisma\/client|\.prisma\/client/.test(imp.moduleSpecifier.text);
      let sym = checker.getSymbolAtLocation(id);
      if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
      if (sym?.declarations?.length) return sym.declarations.some((d) => isPrismaClientFile(d.getSourceFile().fileName));
      // unresolved (re-run on a renamed client): Prisma.Restaurant* or a name imported from @prisma/client
      const p = id.parent;
      if (ts.isQualifiedName(p) && p.right === id && p.left.getText(sf) === 'Prisma') return true;
      if (ts.isPropertyAccessExpression(p) && p.name === id && p.expression.getText(sf) === 'Prisma') return true;
      return importedFromPrisma(sf, id.text);
    };

    const handleString = (lit: ts.StringLiteral) => {
      const value = lit.text;
      const newName = renamedText(value);
      if (!newName || value !== lit.getText(sf).slice(1, -1)) return;
      const p = lit.parent;
      const q = lit.getText(sf)[0];
      // by: ['restaurantId'] / distinct: ['restaurantId'] / by: 'restaurantId'
      const arr = ts.isArrayLiteralExpression(p) ? p.parent : p;
      if (ts.isPropertyAssignment(arr) && ts.isIdentifier(arr.name) && ['by', 'distinct'].includes(arr.name.text) && value !== 'restaurant') {
        const ctx = checker.getContextualType(lit);
        // only Prisma field enums: the contextual type is a string-literal union
        if (ctx && (ctx.isUnion() || ctx.isStringLiteral())) {
          fileEdits.push({ start: lit.getStart(sf), end: lit.getEnd(), text: `${q}${newName}${q}` });
          bump('string:by');
        }
        return;
      }
      // 'restaurantIds' in scope
      if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.InKeyword && p.left === lit) {
        const t = checker.getTypeAtLocation(p.right);
        const decls = declsOfProp(t, value);
        const ok = decls ? classify(decls).rename : !!declsOfProp(t, newName);
        if (ok) {
          fileEdits.push({ start: lit.getStart(sf), end: lit.getEnd(), text: `${q}${newName}${q}` });
          bump('string:in');
        }
        return;
      }
      // Pick<X, 'restaurant'> / Omit<X, 'restaurantId'> / X['restaurant']
      if (ts.isLiteralTypeNode(p)) {
        const owner = typeOwnerOfKeyLiteral(p);
        if (!owner) return;
        const t = checker.getTypeFromTypeNode(owner);
        const decls = declsOfProp(t, value);
        const ok = decls ? classify(decls).rename : !!declsOfProp(t, newName);
        if (ok) {
          fileEdits.push({ start: lit.getStart(sf), end: lit.getEnd(), text: `${q}${newName}${q}` });
          bump('string:type-key');
        }
      }
    };

    visit(sf);
    // comments: `restaurantId` → `businessId`, except notes about the old wire name
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
    for (let k = scanner.scan(); k !== ts.SyntaxKind.EndOfFileToken; k = scanner.scan()) {
      if (k !== ts.SyntaxKind.SingleLineCommentTrivia && k !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
      const c = scanner.getTokenText();
      if (!/restaurantId/.test(c) || /FND-|wire|on purpose|route param/.test(c)) continue;
      const next = c.replace(/\brestaurantId(s?)\b/g, 'businessId$1');
      if (next !== c) {
        fileEdits.push({ start: scanner.getTokenStart(), end: scanner.getTokenEnd(), text: next });
        bump('comment');
      }
    }
    if (!fileEdits.length) continue;
    fileEdits.sort((a, b) => b.start - a.start);
    let out = text;
    let last = Infinity;
    for (const e of fileEdits) {
      if (e.end > last) throw new Error(`overlapping edits in ${rel(sf.fileName)} at ${e.start}`);
      out = out.slice(0, e.start) + e.text + out.slice(e.end);
      last = e.start;
    }
    if (out !== text) {
      filesChanged++;
      edits += fileEdits.length;
      if (!DRY) fs.writeFileSync(sf.fileName, out);
    }
  }

  console.log(`code pass ${pass}: ${edits} edit(s) in ${filesChanged} file(s) ${DRY ? '(dry run)' : ''}`);
  for (const [k, v] of Object.entries(stats).sort()) console.log(`  ${k}: ${v}`);
  console.log('references kept because their declaration is a contract:');
  for (const [k, v] of Object.entries(keptFrom).sort()) console.log(`  ${k}: ${v}`);
  const reviewFile = path.join(repo, 'tools/codemods/.rename-business-id.review.txt');
  fs.writeFileSync(reviewFile, review.join('\n') + '\n');
  console.log(`${review.length} non-test decision(s) worth a look → ${path.relative(repo, reviewFile)}`);
  if (VERBOSE) console.log(review.join('\n'));
  return edits;
}

function isParamPropModifier(k: ts.SyntaxKind): boolean {
  return (
    k === ts.SyntaxKind.PublicKeyword ||
    k === ts.SyntaxKind.PrivateKeyword ||
    k === ts.SyntaxKind.ProtectedKeyword ||
    k === ts.SyntaxKind.ReadonlyKeyword
  );
}

function findAncestor<T extends ts.Node>(n: ts.Node, pred: (x: ts.Node) => x is T): T | undefined {
  let p: ts.Node | undefined = n.parent;
  while (p) {
    if (pred(p)) return p;
    p = p.parent;
  }
  return undefined;
}

const prismaImportCache = new Map<string, Set<string>>();
function importedFromPrisma(sf: ts.SourceFile, name: string): boolean {
  let names = prismaImportCache.get(sf.fileName);
  if (!names) {
    names = new Set();
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
      if (!/^@prisma\/client|\.prisma\/client/.test(st.moduleSpecifier.text)) continue;
      const nb = st.importClause?.namedBindings;
      if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) names.add(el.name.text);
    }
    prismaImportCache.set(sf.fileName, names);
  }
  return names.has(name);
}

/** For `Pick<X, 'k'>`, `Omit<X, 'k' | 'j'>`, `X['k']`: the X type node. */
function typeOwnerOfKeyLiteral(lit: ts.LiteralTypeNode): ts.TypeNode | undefined {
  let n: ts.Node = lit;
  while (ts.isUnionTypeNode(n.parent)) n = n.parent;
  const p = n.parent;
  if (ts.isIndexedAccessTypeNode(p) && p.indexType === n) return p.objectType;
  if (ts.isTypeReferenceNode(p) && p.typeArguments?.length === 2 && p.typeArguments[1] === n) {
    const tn = p.typeName.getText();
    if (tn === 'Pick' || tn === 'Omit') return p.typeArguments[0];
  }
  return undefined;
}

main();
