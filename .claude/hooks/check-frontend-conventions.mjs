#!/usr/bin/env node
/**
 * PostToolUse (advisory): check freshly-edited Svelte files against the frontend
 * UI conventions in CLAUDE.md. Never blocks — it feeds a note back to Claude so
 * violations get fixed in the same turn instead of at review time.
 *
 * Mirrors the rules enforced in review:
 *   - shadcn primitives instead of raw <button>/<input>/<select>/<textarea>/<label>
 *   - design tokens only (no bg-gray-*, text-gray-*, bg-[#hex])
 *   - <Shimmer>/<Skeleton> instead of hand-rolled animate-pulse bars
 *
 * `frontend/scripts/check-design-tokens.mjs` is the authoritative gate (wired into
 * `npm run lint`); this is the fast inline version so you hear about it sooner.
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
if (!/\/frontend\/src\//.test(filePath)) process.exit(0);

// The ui/ directory IS the primitive layer — raw elements are expected there.
const isPrimitive = /\/frontend\/src\/lib\/components\/ui\//.test(filePath);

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

// --- design tokens -------------------------------------------------------
scan(
  /\b(?:bg|text|border|ring|fill|stroke|divide|from|to|via)-(?:gray|grey|slate|zinc|neutral|stone)-\d{2,3}\b/,
  'hardcoded grey — use semantic tokens (background/card/muted/border/foreground)',
);
scan(
  /\b(?:bg|text|border|ring|fill|stroke|shadow|from|to|via)-\[#[0-9a-fA-F]{3,8}\]/,
  'raw hex utility — use a semantic token, or a categorical accent with a full dark: pair',
);

// --- shadcn primitives ---------------------------------------------------
// CASE-SENSITIVE on purpose: Svelte components are capitalized (<Button>, the
// correct shadcn primitive) and raw DOM elements are lowercase (<button>). An
// /i flag here would flag every correct usage as a violation.
// `\b` rather than [\s>] so a tag broken across lines (`<button\n  class=…`)
// still matches — that is the dominant formatting in this codebase.
scan(/<button\b/, 'raw <button> — use Button from $lib/components/ui/button', { skipInPrimitives: true });
scan(/<input\b/, 'raw <input> — use Input / Checkbox from $lib/components/ui', { skipInPrimitives: true });
scan(/<textarea\b/, 'raw <textarea> — use Textarea from $lib/components/ui/textarea', { skipInPrimitives: true });
scan(/<select\b/, 'raw <select> — use Select / NativeSelect from $lib/components/ui', { skipInPrimitives: true });
scan(/<label\b/, 'raw <label> — use Field.Field + Field.Label from $lib/components/ui/field', { skipInPrimitives: true });

// --- loading states ------------------------------------------------------
scan(
  /animate-pulse/,
  'hand-rolled animate-pulse — use <Shimmer> or <Skeleton> with placeholder* data',
  { skipInPrimitives: true },
);

if (!findings.length) process.exit(0);

const context = [
  `UI convention check on ${filePath.split('/frontend/')[1] ?? filePath}:`,
  ...findings,
  '',
  'These are enforced in review (CLAUDE.md > "Frontend UI conventions"). Fix them now',
  'rather than leaving them for the reviewer. Run `npm run lint:tokens` in frontend/',
  'for the authoritative check.',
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
