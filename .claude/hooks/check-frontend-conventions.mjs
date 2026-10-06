#!/usr/bin/env node
/**
 * PostToolUse (advisory): check freshly-edited Svelte files against the web UI
 * conventions in CLAUDE.md. Never blocks — it feeds a note back to Claude so
 * violations get fixed in the same turn instead of at review time.
 *
 * Scope:
 *   - apps/web/src/**      every rule below
 *   - packages/ui/src/**   design-token rules only. packages/ui IS the primitive
 *                          layer (our own components on Bits UI), so raw
 *                          <button>/<input>/… are expected there.
 *
 * Rules (docs/frontend/prd/00-foundations.md §13):
 *   - packages/ui components instead of raw <button>/<input>/<select>/<textarea>/
 *     <dialog>/<label>. No shadcn.
 *   - design tokens only (no bg-gray-*, text-gray-*, bg-[#hex])
 *   - packages/ui Skeleton/Shimmer instead of hand-rolled animate-pulse bars
 *
 * Until packages/ui ships its token lint (successor to the old frontend's
 * check-design-tokens.mjs, FND-FR-90), this hook and review are the gate.
 */

import { readFileSync } from 'node:fs';

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

let payload = {};
try {
  payload = JSON.parse(readStdin() || '{}');
} catch {
  process.exit(0);
}

const tool = payload.tool_name || '';
if (tool !== 'Edit' && tool !== 'Write') process.exit(0);

const filePath = String(payload.tool_input?.file_path ?? '').replace(/\\/g, '/');
if (!filePath.endsWith('.svelte')) process.exit(0);

const WEB_SRC = /\/apps\/web\/src\//;
const UI_SRC = /\/packages\/ui\/src\//;
const isWeb = WEB_SRC.test(filePath);
const isPrimitive = UI_SRC.test(filePath);
if (!isWeb && !isPrimitive) process.exit(0);

let src = '';
try {
  src = readFileSync(payload.tool_input.file_path, 'utf8');
} catch {
  process.exit(0);
}

// Blank out <script> blocks and comments so we only lint markup — but replace
// them with an equal number of newlines rather than deleting them, so reported
// line numbers still match the real file.
const blankOut = (text) => text.replace(/[^\n]/g, '');
const markup = src
  .replace(/<script[\s\S]*?<\/script>/gi, blankOut)
  .replace(/<!--[\s\S]*?-->/g, blankOut);

const lines = markup.split('\n');
const findings = [];

const scan = (re, message, { skipInPrimitives = false } = {}) => {
  if (skipInPrimitives && isPrimitive) return;
  const hits = [];
  lines.forEach((line, i) => {
    if (re.test(line)) hits.push(i + 1);
    re.lastIndex = 0;
  });
  if (hits.length) {
    findings.push(`  ${message} (line${hits.length > 1 ? 's' : ''} ${hits.slice(0, 6).join(', ')}${hits.length > 6 ? ', …' : ''})`);
  }
};

// --- design tokens (apps/web and packages/ui) ----------------------------
scan(
  /\b(?:bg|text|border|ring|fill|stroke|divide|from|to|via)-(?:gray|grey|slate|zinc|neutral|stone)-\d{2,3}\b/,
  'hardcoded grey — use semantic tokens (background/card/muted/border/foreground)',
);
scan(
  /\b(?:bg|text|border|ring|fill|stroke|shadow|from|to|via)-\[#[0-9a-fA-F]{3,8}\]/,
  'raw hex utility — use a semantic token, or a categorical accent with a full dark: pair',
);

// --- packages/ui components (apps/web only) ------------------------------
// CASE-SENSITIVE on purpose: Svelte components are capitalized (<Button>, the
// correct packages/ui component) and raw DOM elements are lowercase (<button>).
// An /i flag here would flag every correct usage as a violation.
// `\b` rather than [\s>] so a tag broken across lines (`<button\n  class=…`)
// still matches.
const UI = 'from packages/ui (our own components on Bits UI; no shadcn)';
scan(/<button\b/, `raw <button> — use Button / IconButton ${UI}`, { skipInPrimitives: true });
scan(/<input\b/, `raw <input> — use Input / Checkbox / Switch / NumberInput / MoneyInput ${UI}`, { skipInPrimitives: true });
scan(/<textarea\b/, `raw <textarea> — use Textarea ${UI}`, { skipInPrimitives: true });
scan(/<select\b/, `raw <select> — use Select / NativeSelect / Combobox ${UI}`, { skipInPrimitives: true });
scan(/<dialog\b/, `raw <dialog> — use Dialog / AlertDialog / Sheet ${UI}`, { skipInPrimitives: true });
scan(/<label\b/, `raw <label> — use Field (Label, Description, Error) ${UI}`, { skipInPrimitives: true });

// --- loading states ------------------------------------------------------
scan(
  /animate-pulse/,
  'hand-rolled animate-pulse — use the packages/ui Skeleton/Shimmer (structure-mirroring) or Section',
  { skipInPrimitives: true },
);

if (!findings.length) process.exit(0);

const rel = filePath.match(/(?:apps\/web|packages\/ui)\/src\/.*$/)?.[0] ?? filePath;
const context = [
  `UI convention check on ${rel}:`,
  ...findings,
  '',
  'These are enforced in review (CLAUDE.md > "Web UI conventions"; PRD 00 §13). Fix',
  'them now rather than leaving them for the reviewer.',
].join('\n');

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext: context,
    },
  }),
);
process.exit(0);
