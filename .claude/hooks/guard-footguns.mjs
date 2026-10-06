#!/usr/bin/env node
/**
 * PreToolUse guard for Bash / PowerShell.
 *
 * Hard-blocks the three operations that have repeatedly broken this repo:
 *   1. `prisma migrate dev` / `migrate reset` / `db push --force-reset`
 *      -> the local dev DB is drifted; these want to RESET it. Hand-author
 *         migrations instead (see the `prisma-migration` skill).
 *   2. Killing node / dev servers (taskkill, Stop-Process, kill-port, pkill)
 *      -> the user runs their own dev servers; never manage them.
 *   3. Repo-wide `npm run lint` in backend/
 *      -> backend lint is `eslint --fix`; it strips Prisma-required
 *         `as object` assertions and breaks `tsc`. Lint single files instead.
 *
 * Exit 2 => tool call is denied and stderr is shown to Claude.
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

const toolName = payload.tool_name || '';
if (toolName !== 'Bash' && toolName !== 'PowerShell') process.exit(0);

const cmd = String(payload.tool_input?.command ?? '');
const cwd = String(payload.cwd ?? '').replace(/\\/g, '/');
if (!cmd.trim()) process.exit(0);

const deny = (reason) => {
  process.stderr.write(reason + '\n');
  process.exit(2);
};

// ---------------------------------------------------------------- 1. Prisma
const RESET_PATTERNS = [
  /prisma\s+migrate\s+dev\b/i,
  /prisma\s+migrate\s+reset\b/i,
  /prisma\s+db\s+push\b[^\n]*--force-reset/i,
  /prisma\s+migrate\s+diff\b[^\n]*--script[^\n]*--from-empty/i,
];
if (RESET_PATTERNS.some((re) => re.test(cmd))) {
  deny(
    [
      'BLOCKED: this Prisma command wants to RESET the local dev database, which is drifted.',
      '',
      'Use the hand-authored migration protocol instead:',
      '  1. write prisma/migrations/<timestamp>_<name>/migration.sql by hand',
      '  2. npx prisma generate                       # regenerate types',
      '  3. npx prisma db execute --file <that file>  # apply to local DB',
      '  4. npx prisma migrate resolve --applied <name>',
      '',
      'The `prisma-migration` skill walks through this. If you genuinely need a reset,',
      'ask the user to run it themselves with `! <command>`.',
    ].join('\n'),
  );
}

// ------------------------------------------------------- 2. Killing servers
const KILL_PATTERNS = [
  /taskkill[^\n]*node\.exe/i,
  /\bkillall\b[^\n]*node/i,
  /kill-port\b/i,
  /npx\s+kill-port/i,
  /fuser\s+-k[^\n]*(3000|5173)/i,
];

// Order-independent: `Get-Process node | Stop-Process` names the target BEFORE the
// verb, so a single ordered regex misses it. Match verb and target separately.
const KILL_VERB = /\b(Stop-Process|pkill|taskkill)\b/i;
const DEV_TARGET = /\b(node|node\.exe|vite|nest|bun)\b|-(?:LocalPort|Port)\s*[= ]?\s*(?:3000|5173|5174|5175)|\b(?:3000|5173|5174|5175)\b/i;

if (
  KILL_PATTERNS.some((re) => re.test(cmd)) ||
  (KILL_VERB.test(cmd) && DEV_TARGET.test(cmd))
) {
  deny(
    [
      'BLOCKED: never kill or restart the dev servers — the user runs those.',
      '',
      'Work around the symptom instead:',
      '  - EADDRINUSE on :3000/:5173  -> the server is already up; just use it.',
      '  - locked Prisma query-engine DLL on Windows -> `npx prisma generate` will',
      '    fail while the backend is running; skip generate, or ask the user to',
      '    restart the backend themselves.',
      '',
      'If a restart is truly required, ask the user to run it via `! <command>`.',
    ].join('\n'),
  );
}

// ------------------------------------------------ 3. Repo-wide backend lint
const isBackendContext =
  /(^|\/)backend$/.test(cwd) || /\bbackend\b/.test(cmd) || /cd\s+backend/.test(cmd);
const isFrontendContext = /(^|\/)frontend$/.test(cwd) || /\bfrontend\b/.test(cmd);

const looksLikeRepoWideLint =
  /npm\s+run\s+lint\b/.test(cmd) ||
  /eslint\s+["']?\{src,apps,libs,test\}/.test(cmd) ||
  (/\beslint\b/.test(cmd) && /--fix\b/.test(cmd) && /\bsrc\/\*\*|\bsrc\b\s*$/.test(cmd));

if (looksLikeRepoWideLint && isBackendContext && !isFrontendContext) {
  deny(
    [
      "BLOCKED: backend `npm run lint` is `eslint --fix` and rewrites the whole tree.",
      "It strips Prisma-required `as object` assertions and breaks `npx tsc --noEmit`.",
      '',
      'Lint only the files you touched, without --fix:',
      '  npx eslint src/modules/<feature>/<file>.ts',
      '',
      'Then verify with `npx tsc --noEmit`. (frontend `npm run lint` is safe — it is',
      'prettier --check + eslint + the design-token guardrail, no autofix.)',
    ].join('\n'),
  );
}

process.exit(0);
