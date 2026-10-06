#!/usr/bin/env node
/**
 * PostToolUse (advisory): flag Prisma queries in API services (apps/api/src) that look
 * genuinely tenant-blind.
 *
 * Multi-tenancy rule from CLAUDE.md: business-data queries must be scoped by
 * `restaurantId`. A missed filter is a cross-tenant leak, not a style nit.
 *
 * The naive version of this check ("does this one query mention restaurantId")
 * is unusably noisy, because two legitimate patterns dominate the codebase:
 *
 *   1. fetch-then-mutate — findFirst({where:{id, restaurantId}}) to verify
 *      ownership, throw if missing, then update({where:{id}}).
 *   2. scoping through a tenant-owned FK — findMany({where:{tableId}}) where
 *      the table itself belongs to the restaurant.
 *
 * So the unit of analysis here is the enclosing METHOD, not the single call.
 * If a method demonstrates any tenant awareness at all, its queries are treated
 * as deliberate. Only methods with NO notion of a tenant anywhere in their body
 * are reported — which is the case that actually leaks.
 *
 * Never blocks. Emits additionalContext for Claude to confirm or dismiss.
 */

import { readFileSync } from 'node:fs';

// Models that are NOT tenant-scoped — platform-level, auth, or billing tables.
const GLOBAL_MODELS = new Set([
  'user', 'session', 'account', 'verification', 'jwks',
  'business', 'businessUser', 'businessType', 'businessFeature',
  'plan', 'subscription', 'subscriptionPlan', 'invoice',
  'platformSettings', 'webhookEvent', 'auditLog', 'announcement',
  'endCustomer', 'endCustomerSession', 'endCustomerAddress',
  'franchise', 'franchiseMember',
  'emailTemplate', 'notificationTemplate', 'featureFlag',
]);

const TENANT_KEYS = /\b(restaurantId|restaurant_id|businessId|business_id|tenantId)\b/;

// Scheduled sweeps run platform-wide on purpose — a nightly points-expiry or
// cleanup job legitimately crosses every tenant. Not a leak.
const SCHEDULED = /@(Cron|Interval|Timeout)\s*\(/;

// A query keyed on an unguessable token IS the authorization check (public order
// tracking, magic links, QR sessions). Scoping it by restaurantId would be
// redundant — the caller does not know the restaurant either.
const TOKEN_CREDENTIAL =
  /\b(trackingToken|orderToken|sessionToken|accessToken|inviteToken|resetToken|magicToken|token|publicId|shareId)\b\s*[,:]/;

const SCOPED_METHODS =
  /\b(findMany|findFirst|findFirstOrThrow|updateMany|deleteMany|count|aggregate|groupBy|update|delete|upsert)\b/;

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
// The API lives in apps/api/src. The legacy backend/src form is still accepted
// so the check does not silently switch off in an old checkout.
const API_SRC = /\/(?:apps\/api|backend)\/src\//;
if (!API_SRC.test(filePath)) process.exit(0);
if (!/\.ts$/.test(filePath)) process.exit(0);
if (/\.spec\.ts$|\.e2e-spec\.ts$/.test(filePath)) process.exit(0);

let src = '';
try {
  src = readFileSync(payload.tool_input.file_path, 'utf8');
} catch {
  process.exit(0);
}

// --- split the file into class-method regions ----------------------------
// Class methods sit at two-space indent inside the class body.
const methodRe =
  /^ {2}(?:(?:private|public|protected|static|async|readonly)\s+)*(?:async\s+)?([a-zA-Z_$][\w$]*)\s*(?:<[^>\n]*>)?\s*\(/gm;

const regions = [];
let m;
while ((m = methodRe.exec(src)) !== null) {
  // Skip control keywords that can appear at this indent inside a nested block.
  if (['if', 'for', 'while', 'switch', 'catch', 'return'].includes(m[1])) continue;
  regions.push({ name: m[1], start: m.index });
}
for (let i = 0; i < regions.length; i++) {
  regions[i].end = i + 1 < regions.length ? regions[i + 1].start : src.length;
}
// Fallback: if we found no methods, treat the whole file as one region.
if (!regions.length) regions.push({ name: '<file>', start: 0, end: src.length });

const lineOf = (idx) => src.slice(0, idx).split('\n').length;

const findings = [];
let suppressed = 0;

for (const region of regions) {
  const body = src.slice(region.start, region.end);

  // Does this method know about tenancy AT ALL? A restaurantId parameter, an
  // ownership pre-check, an audit-log call — any of it counts as deliberate.
  const tenantAware = TENANT_KEYS.test(body);

  // Look just above the signature for a @Cron/@Interval decorator.
  const preamble = src.slice(Math.max(0, region.start - 200), region.start);
  const isScheduled = SCHEDULED.test(preamble);

  const callRe =
    /(?:this\.)?(?:prisma|tx|client)\s*\.\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\.\s*([a-zA-Z]+)\s*\(/g;
  let call;
  while ((call = callRe.exec(body)) !== null) {
    const [, model, method] = call;
    if (!SCOPED_METHODS.test(method)) continue;
    if (GLOBAL_MODELS.has(model)) continue;

    if (tenantAware || isScheduled || TOKEN_CREDENTIAL.test(body)) {
      suppressed++;
      continue;
    }

    findings.push(
      `  line ${lineOf(region.start + call.index)}: prisma.${model}.${method}() in ${region.name}()`,
    );
  }
}

if (!findings.length) process.exit(0);

const rel = filePath.match(/(?:apps\/api|backend)\/src\/.*$/)?.[0] ?? filePath;
const context = [
  `Tenant-isolation check on ${rel}:`,
  '',
  'These Prisma calls sit in methods with NO reference to restaurantId/businessId',
  'anywhere in the method body — so there is no ownership pre-check and no tenant',
  'filter:',
  ...findings.slice(0, 12),
  findings.length > 12 ? `  … and ${findings.length - 12} more` : '',
  '',
  'Confirm each one either (a) adds a restaurantId filter, (b) scopes through a',
  'tenant-owned foreign key whose parent was already verified by the caller, or',
  '(c) queries a genuinely global model — in which case add that model to',
  'GLOBAL_MODELS in .claude/hooks/check-tenant-scope.mjs so this stops firing.',
  suppressed
    ? `\n(${suppressed} other quer${suppressed === 1 ? 'y was' : 'ies were'} not reported: their method does reference a tenant id.)`
    : '',
]
  .filter(Boolean)
  .join('\n');

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext: context,
    },
  }),
);
process.exit(0);
