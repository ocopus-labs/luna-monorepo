#!/usr/bin/env node
// Regenerates the raw route inventory used by docs/api-audit/.
// Run from the API app:  cd apps/api && node ../../docs/api-audit/extract-routes.js
// (it chdirs to apps/api itself, so running it from anywhere also works).
// Writes docs/api-audit/routes.json and docs/api-audit/01-ENDPOINT-INVENTORY.md
const fs = require("fs");
const path = require("path");

process.chdir(path.resolve(__dirname, "../../apps/api"));

// Every controller under src/, tracked or not (src/app.controller.ts and
// src/email/ live outside src/modules).
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = dir + "/" + e.name;
    if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(p);
    return e.name.endsWith(".controller.ts") ? [p.replace(/^\.\//, "")] : [];
  });
}
const files = walk("src").sort();

// A controller only serves traffic if a module reachable from AppModule lists
// it (src/email/ has its own EmailModule that nothing imports).
function walkModules(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = dir + "/" + e.name;
    if (e.isDirectory()) return walkModules(p);
    return e.name.endsWith(".module.ts") ? [p] : [];
  });
}
const modules = {};
for (const f of walkModules("src")) {
  const text = stripComments(fs.readFileSync(f, "utf8"));
  const name = (text.match(/export class (\w+Module)\b/) || [])[1];
  if (name) modules[name] = text;
}
const reachable = new Set();
const queue = ["AppModule"];
while (queue.length) {
  const name = queue.shift();
  if (reachable.has(name) || !modules[name]) continue;
  reachable.add(name);
  const body = modules[name].slice(modules[name].indexOf("@Module("));
  for (const [ref] of body.matchAll(/\b\w+Module\b/g)) queue.push(ref);
}
const moduleText = [...reachable].map((n) => modules[n]).join("\n");

// Blank out comments but keep newlines, so decorators quoted in JSDoc don't
// count and line numbers stay correct.
function stripComments(src) {
  const keepLines = (s) => s.replace(/[^\n]/g, " ");
  return src
    .replace(/\/\*[\s\S]*?\*\//g, keepLines)
    .replace(/(^|[^:'"`\\])(\/\/[^\n]*)/g, (_, pre, c) => pre + keepLines(c));
}

const NAMES =
  "BusinessRoles|Roles|AllowAnonymous|OptionalAuth|UseGuards|RequireBusinessFeature|RequireFeature|Throttle|SkipThrottle|UseInterceptors|HttpCacheTTL|Public";

// Pull every decorator call in `block`, balancing parens so multi-line
// decorators like @BusinessRoles(\n A,\n B\n) come through whole.
function decorators(block) {
  const re = new RegExp("@(" + NAMES + ")[(]", "g");
  const res = [];
  let m;
  while ((m = re.exec(block))) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < block.length; i++) {
      if (block[i] === "(") depth++;
      else if (block[i] === ")" && --depth === 0) break;
    }
    res.push(block.slice(m.index, i + 1).replace(/\s+/g, " "));
  }
  return res;
}

const out = [];
for (const f of files) {
  const src = stripComments(fs.readFileSync(f, "utf8"));
  const parts = f.split("/");
  const modName = f.startsWith("src/modules/")
    ? parts[2]
    : parts.length > 2
      ? parts[1]
      : "app";
  // A file can declare several controllers (e.g. a business-scoped one and a
  // public one), so treat each `@Controller(...) ... class X { ... }` segment
  // on its own; the segment runs until the next @Controller.
  const starts = [...src.matchAll(/@Controller\(/g)].map((x) => x.index);
  starts.forEach((segStart, s) => {
    const segEnd = s + 1 < starts.length ? starts[s + 1] : src.length;
    // Class decorators may sit above @Controller (back to the previous segment).
    const decoStart = s ? src.lastIndexOf("}", segStart) : 0;
    const seg = src.slice(segStart, segEnd);
    const cm =
      seg.match(
        /@Controller\(\s*(?:'([^']*)'|"([^"]*)"|\{[^}]*path:\s*'([^']*)')?/,
      ) || [];
    const prefix = cm[1] || cm[2] || cm[3] || "";
    const ci = segStart + seg.search(/export class|\nclass /);
    const cls = decorators(src.slice(decoStart, ci));
    const body = src.slice(ci, segEnd);
    const className = (body.match(/class\s+(\w+)/) || [])[1];
    const mounted = new RegExp("\\b" + className + "\\b").test(moduleText);
    const re =
      /@(Get|Post|Put|Patch|Delete|All)\(\s*(?:'([^']*)'|"([^"]*)"|`([^`]*)`|\[([^\]]*)\])?[^)]*\)/g;
    const hits = [];
    let m;
    while ((m = re.exec(body))) hits.push(m);
    hits.forEach((hit, h) => {
      const start = h ? body.lastIndexOf("}", hit.index) : 0;
      const after = body.slice(hit.index);
      const hm = after.match(/\n\s*(?:async\s+)?(\w+)\s*\(/);
      const block = body.slice(
        Math.max(start, 0),
        hit.index + (hm ? hm.index : 0),
      );
      // `@Get(['me', 'profile'])`: one route per path in the array.
      const subs = hit[5] !== undefined
        ? [...hit[5].matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)].map((s) => s[1] ?? s[2] ?? s[3])
        : [hit[2] ?? hit[3] ?? hit[4] ?? ""];
      for (const sub of subs) out.push({
        module: modName,
        file: f.replace("src/modules/", ""),
        controller: className,
        mounted,
        line: src.slice(0, ci + hit.index).split("\n").length,
        method: hit[1].toUpperCase(),
        path: ("/" + [prefix, sub].filter(Boolean).join("/")).replace(
          /\/+/g,
          "/",
        ),
        handler: hm && hm[1],
        classDecorators: cls,
        decorators: decorators(block),
      });
    });
  });
}

const outDir = path.resolve(__dirname);
fs.writeFileSync(
  path.join(outDir, "routes.json"),
  JSON.stringify(out, null, 1),
);

// Markdown inventory
const short = (d) =>
  d
    .replace(/@BusinessRoles\(\s*\)/, "any member")
    .replace(/@BusinessRoles\((.*)\)/, "roles: $1")
    .replace(/@Roles\((.*)\)/, "platform: $1")
    .replace(/@AllowAnonymous\(\)/, "PUBLIC")
    .replace(/@OptionalAuth\(\)/, "optional-auth")
    .replace(/@UseGuards\((.*)\)/, "guard: $1")
    .replace(/@RequireBusinessFeature\((.*)\)/, "feature: $1")
    .replace(/@RequireFeature\((.*)\)/, "plan: $1")
    .replace(/@HttpCacheTTL\((.*)\)/, "cache $1s")
    .replace(/@Throttle\((.*)\)/, "throttle $1")
    .replace(/@SkipThrottle\((.*)\)/, "no-throttle")
    .replace(/USER_ROLES\.|BUSINESS_ROLES\.|BusinessRole\./g, "")
    .replace(/\|/g, "\\|");

const byMod = {};
for (const r of out) (byMod[r.module] ||= []).push(r);
let md = `# 01 — Endpoint Inventory (generated)\n\n`;
md += `> Generated by \`docs/api-audit/extract-routes.js\` — do not hand-edit; rerun instead.\n`;
md += `> ${out.length} HTTP routes across ${files.length} controllers. Paths are relative to the \`/api/v1\` prefix except \`/webhook/*\`.\n`;
md += `> "Access" merges class-level and method-level decorators; method-level wins in Nest's \`getAllAndOverride\`. No access decorator = global \`AuthGuard\` only (any logged-in user).\n\n`;
md += `| Module | Routes |\n|---|---|\n`;
for (const k of Object.keys(byMod).sort())
  md += `| [${k}](#${k}) | ${byMod[k].length} |\n`;
for (const k of Object.keys(byMod).sort()) {
  md += `\n## ${k}\n\n| Method | Path | Handler | Access / feature | Cache / throttle | Source |\n|---|---|---|---|---|---|\n`;
  for (const r of byMod[k]) {
    const all = [
      ...r.classDecorators.map((d) => "[class] " + d),
      ...r.decorators,
    ];
    const access = all
      .filter(
        (d) => !/HttpCacheTTL|Throttle|SkipThrottle|UseInterceptors/.test(d),
      )
      .map(short);
    const perf = all
      .filter((d) => /HttpCacheTTL|Throttle|SkipThrottle/.test(d))
      .map(short);
    const where = `\`${r.file}:${r.line}\`` + (r.mounted ? "" : " **NOT MOUNTED**");
    md += `| ${r.method} | \`${r.path}\` | ${r.handler} | ${access.join("<br>") || "_auth only_"} | ${perf.join("<br>")} | ${where} |\n`;
  }
}
fs.writeFileSync(path.join(outDir, "01-ENDPOINT-INVENTORY.md"), md);
console.log(`${out.length} routes, ${files.length} controllers`);
