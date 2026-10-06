#!/usr/bin/env node
/**
 * PostToolUse: silently normalize CRLF -> LF on files written by Edit/Write.
 *
 * Editing on Windows writes CRLF, but this repo is LF. Left alone, every touched
 * file shows up as a whole-file rewrite in `git diff` and commits balloon.
 * This rewrites the file in place immediately after the edit lands.
 *
 * Only touches text source files inside the repo. Binary, lockfiles, and
 * anything outside the allowlist are left alone.
 */

import { readFileSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';

const EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.svelte', '.svx', '.astro', '.css', '.scss', '.html',
  '.json', '.jsonc', '.md', '.mdx',
  '.prisma', '.sql', '.yml', '.yaml', '.sh', '.env', '.example',
]);

// Never rewrite these, even if the extension matches.
const SKIP = [
  /node_modules/,
  /[/\\]\.git[/\\]/,
  /package-lock\.json$/,
  /pnpm-lock\.yaml$/,
  /[/\\]\.turbo[/\\]/,
  /[/\\]\.astro[/\\]/,
  /[/\\]build[/\\]/,
  /[/\\]dist[/\\]/,
  /[/\\]\.svelte-kit[/\\]/,
];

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
if (tool !== 'Edit' && tool !== 'Write' && tool !== 'NotebookEdit') process.exit(0);

const filePath = payload.tool_input?.file_path;
if (!filePath) process.exit(0);

const normalized = String(filePath).replace(/\\/g, '/');
if (SKIP.some((re) => re.test(normalized))) process.exit(0);
if (!EXTENSIONS.has(path.extname(normalized).toLowerCase())) process.exit(0);

try {
  const stat = statSync(filePath);
  if (!stat.isFile() || stat.size > 5 * 1024 * 1024) process.exit(0);

  const buf = readFileSync(filePath);
  if (!buf.includes(0x0d)) process.exit(0); // no CR at all, nothing to do
  if (buf.includes(0x00)) process.exit(0); // looks binary

  const text = buf.toString('utf8');
  const fixed = text.replace(/\r\n/g, '\n');
  if (fixed === text) process.exit(0);

  writeFileSync(filePath, fixed, 'utf8');
} catch {
  // Never fail the tool call over line endings.
}

process.exit(0);
