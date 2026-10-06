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
 *   3. Autofix lint across the API (`lint:fix`, `eslint --fix` over src/test)
 *      -> `--fix` strips Prisma-required `as object` assertions and breaks
 *         `tsc`. Plain `lint` is check-only since the monorepo move and is
 *         allowed; fix single files instead.
 *
 * Exit 2 => tool call is denied and stderr is shown to Claude.
 */

import { existsSync, readFileSync } from 'node:fs';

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
const cwd = String(payload.cwd ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
if (!cmd.trim()) process.exit(0);

const deny = (reason) => {
  process.stderr.write(reason + '\n');
  process.exit(2);
};

// ---------------------------------------------------------------- 1. Prisma
// Matches npx/pnpm exec/pnpm --filter api exec/pnpm dlx alike: the guard keys
// on the `prisma migrate …` words, not on how prisma is launched.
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
      'Use the hand-authored migration protocol instead (from apps/api):',
      '  1. write prisma/migrations/<timestamp>_<name>/migration.sql by hand',
      '  2. pnpm exec prisma generate                       # regenerate types',
      '  3. pnpm exec prisma db execute --file <that file>  # apply to local DB',
      '  4. pnpm exec prisma migrate resolve --applied <name>',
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
  /kill-port\b/i, // npx / pnpm dlx / pnpx kill-port alike
  /fuser\s+-k[^\n]*(3000|4321|5173)/i,
];

// Order-independent: `Get-Process node | Stop-Process` names the target BEFORE the
// verb, so a single ordered regex misses it. Match verb and target separately.
const KILL_VERB = /\b(Stop-Process|pkill|taskkill)\b/i;
const DEV_TARGET = /\b(node|node\.exe|vite|nest|bun|turbo|astro)\b|-(?:LocalPort|Port)\s*[= ]?\s*(?:3000|4321|5173|5174|5175)|\b(?:3000|4321|5173|5174|5175)\b/i;

if (
  KILL_PATTERNS.some((re) => re.test(cmd)) ||
  (KILL_VERB.test(cmd) && DEV_TARGET.test(cmd))
) {
  deny(
    [
      'BLOCKED: never kill or restart the dev servers — the user runs those.',
      '',
      'Work around the symptom instead:',
      '  - EADDRINUSE on :3000/:5173/:4321  -> the server is already up; just use it.',
      '  - locked Prisma query-engine DLL on Windows -> `pnpm --filter api db:generate`',
      '    fails while the API is running; skip generate, or ask the user to restart',
      '    the API themselves.',
      '',
      'If a restart is truly required, ask the user to run it via `! <command>`.',
    ].join('\n'),
  );
}

// ------------------------------------------------- 3. Autofix lint on the API
// The API is in play when the shell is inside apps/api, the command targets it
// (`--filter api`, `-F api`, `cd apps/api`, an apps/api path), or it goes through
// turbo / a root script, which fans out to every workspace including the API.
// A legacy `backend` cwd counts too, unless it is a monorepo root (this working
// copy lives at D:\ocopus\backend until it is relocated to D:\ocopus).
const isWorkspaceRoot = cwd !== '' && existsSync(`${cwd}/pnpm-workspace.yaml`);
const inApiDir =
  /(^|\/)apps\/api(\/|$)/.test(cwd) || (/(^|\/)backend$/.test(cwd) && !isWorkspaceRoot);
const targetsApi =
  /(?:--filter|-F)(?:\s+|=)["']?(?:api|\.\/apps\/api|apps\/api)\b(?!-)/.test(cmd) ||
  /\bcd\s+["']?(?:\S*\/)?(?:apps\/api|backend)\b/.test(cmd) ||
  /\bapps\/api\b/.test(cmd) ||
  /\bturbo\b/.test(cmd);
const filterTargets = [...cmd.matchAll(/(?:--filter|-F)(?:\s+|=)["']?([^\s"']+)/g)].map((m) => m[1]);
const scopedElsewhere =
  filterTargets.length > 0 && filterTargets.every((t) => !/^(?:\.\/)?(?:apps\/)?api$/.test(t) && t !== '...' && t !== '*');
const inOtherWorkspace = /(^|\/)(apps\/(?!api(\/|$))[^/]+|packages\/[^/]+)(\/|$)/.test(cwd);

// `lint:fix` from the root (turbo fans out) or anywhere in API context.
const runsLintFix = /(?:^|[\s;&|(])(?:pnpm|npm|yarn|bun)\b[^\n;&|]*\blint:fix\b|\bturbo\b[^\n;&|]*\blint:fix\b/.test(cmd);
// `eslint --fix` over the whole tree (src/test globs, a bare src, or `.`).
const eslintFixWide =
  /\beslint\b/.test(cmd) &&
  /--fix\b/.test(cmd) &&
  /\{src,test\}|\{src,apps,libs,test\}|\bsrc\/\*\*|\btest\/\*\*|\beslint\b[^\n]*\s(?:\.|src|test)(?:\s|$)/.test(cmd);

const apiContext = inApiDir || targetsApi || (!inOtherWorkspace && !scopedElsewhere);

if ((runsLintFix || eslintFixWide) && apiContext && !(scopedElsewhere && !inApiDir)) {
  deny(
    [
      'BLOCKED: autofix lint across the API (`lint:fix` / `eslint --fix` over src) rewrites',
      'the whole tree. It strips Prisma-required `as object` assertions and breaks',
      '`pnpm --filter api typecheck`.',
      '',
      'Plain lint is check-only and allowed:',
      '  pnpm --filter api lint',
      'Fix only the files you touched (from apps/api):',
      '  pnpm exec eslint --fix src/modules/<feature>/<file>.ts',
      '',
      'Then verify with `pnpm --filter api typecheck`.',
    ].join('\n'),
  );
}

process.exit(0);
