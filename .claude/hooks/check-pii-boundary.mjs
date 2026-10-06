#!/usr/bin/env node
/**
 * PostToolUse (advisory): catch the two silent PII failures in the encrypted
 * `Customer` path.
 *
 * Both are invisible in dev, because field encryption is disabled without a key —
 * which is exactly why they are worth a hook rather than a code review.
 *
 *  1. Plaintext write. `prisma.customer.create/update/upsert` that sets phone /
 *     email / taxId / address directly instead of spreading
 *     buildEncryptedCustomerPii(). Writes a plaintext row that is then
 *     indistinguishable from legacy data, because decryptCustomerPii tolerates
 *     plaintext by design.
 *
 *  2. Equality lookup on ciphertext. AES-GCM uses a random IV, so the same phone
 *     encrypts differently every time and `where: { phone }` matches NOTHING once
 *     a key is set. Lookups must key off phoneIndex/emailIndex (encryption on) or
 *     the restaurantId_phone composite unique (encryption off).
 *
 * Never blocks. See .claude/agents/pii-boundary-auditor.md for the full audit.
 */

import { readFileSync } from 'node:fs';

const ENCRYPTED_FIELDS = ['phone', 'email', 'taxId', 'address'];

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
if (/\.spec\.ts$/.test(filePath)) process.exit(0);
// The crypto helpers themselves legitimately name these fields.
if (/\/lib\/crypto\//.test(filePath)) process.exit(0);

let src = '';
try {
  src = readFileSync(payload.tool_input.file_path, 'utf8');
} catch {
  process.exit(0);
}

// Only relevant to files that actually touch the Customer model.
if (!/\bcustomer\s*\.\s*(create|update|upsert|findFirst|findMany|findUnique|count|updateMany)/.test(src)) {
  process.exit(0);
}

const lineOf = (idx) => src.slice(0, idx).split('\n').length;

// Remove PII-helper call expressions (and their arguments) from a snippet.
// The field names passed INTO buildEncryptedCustomerPii / buildPiiWriteData /
// encryptField are correct usage — only names left outside such a call are
// direct plaintext sets. Local wrappers count: customer.service.ts routes
// everything through a private `buildPiiWriteData()`.
const HELPER_CALL = /(?:\.\.\.\s*)?(?:this\.)?[A-Za-z_$][\w$]*(?:Pii|PII|ncrypt)[\w$]*\s*\(/g;

const stripHelperCalls = (text) => {
  let out = text;
  for (let guard = 0; guard < 20; guard++) {
    HELPER_CALL.lastIndex = 0;
    const hit = HELPER_CALL.exec(out);
    if (!hit) break;
    const open = hit.index + hit[0].length - 1;
    let depth = 0;
    let close = out.length;
    for (let i = open; i < out.length; i++) {
      const ch = out[i];
      if (ch === '(' || ch === '{' || ch === '[') depth++;
      else if (ch === ')' || ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    out = out.slice(0, hit.index) + out.slice(close + 1);
  }
  return out;
};

// Match `phone:` and the shorthand `{ restaurantId, phone }`, but not the
// property access `dto.phone`.
const fieldSet = (field) => new RegExp(`(?<![.\\w])${field}\\s*[:,}]`);

// Extract the balanced argument object of a prisma call starting at `from`.
const argsAt = (from) => {
  let depth = 0;
  for (let i = from; i < src.length && i < from + 8000; i++) {
    const ch = src[i];
    if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return src.slice(from, i + 1);
    }
  }
  return src.slice(from, from + 800);
};

const writes = [];
const lookups = [];

const callRe =
  /(?:this\.)?(?:prisma|tx|client)\s*\.\s*customer\s*\.\s*([a-zA-Z]+)\s*\(/g;
let m;
while ((m = callRe.exec(src)) !== null) {
  const method = m[1];
  const args = argsAt(m.index + m[0].length - 1);
  const line = lineOf(m.index);

  if (/^(create|update|upsert|updateMany|createMany)$/.test(method)) {
    // Fields named inside a PII-helper call are correct usage — strip those
    // regions first, then look for what remains as a direct assignment.
    const outside = stripHelperCalls(args);
    const direct = ENCRYPTED_FIELDS.filter((f) => fieldSet(f).test(outside));
    // A spread of a variable built elsewhere from the helper also counts.
    const spreadsPii = /\.\.\.\s*(?:pii|encrypted\w*|piiData)\b/i.test(outside);
    // Writing phoneIndex/emailIndex in the same statement means the author is
    // deliberately managing the blind indexes — the erasure/anonymization paths
    // null them alongside the redacted values, which is correct.
    const indexAware = /(phoneIndex|emailIndex)\s*:/.test(outside);
    if (direct.length && !spreadsPii && !indexAware) {
      writes.push(`  line ${line}: customer.${method}() sets ${direct.join(', ')} directly`);
    }
  }

  if (/^(findFirst|findMany|findUnique|count|updateMany|deleteMany)$/.test(method)) {
    const whereMatch = args.match(/where\s*:\s*\{[\s\S]*/);
    const where = whereMatch ? whereMatch[0] : '';
    // The composite unique legitimately names `phone` inside it.
    const usesComposite = /restaurantId_phone|restaurantId_email/.test(where);
    const usesIndex = /phoneIndex|emailIndex/.test(where);
    const badKeys = ['phone', 'email', 'taxId'].filter((f) =>
      fieldSet(f).test(stripHelperCalls(where)),
    );
    if (badKeys.length && !usesComposite && !usesIndex) {
      lookups.push(
        `  line ${line}: customer.${method}() filters on ${badKeys.join(', ')} — encrypted column`,
      );
    }
  }
}

if (!writes.length && !lookups.length) process.exit(0);

const rel = filePath.match(/(?:apps\/api|backend)\/src\/.*$/)?.[0] ?? filePath;
const parts = [`Customer-PII check on ${rel}:`, ''];

if (writes.length) {
  parts.push(
    'Plaintext write into the encrypted path — these bypass buildEncryptedCustomerPii()',
    'and store readable PII that is then indistinguishable from legacy rows:',
    ...writes,
    '',
  );
}
if (lookups.length) {
  parts.push(
    'Equality lookup on an encrypted column — AES-GCM uses a random IV, so this',
    'matches NOTHING once ENCRYPTION_KEY is set. It appears to work in dev only',
    'because encryption is disabled there:',
    ...lookups,
    '',
  );
}

parts.push(
  'Correct patterns (both in src/modules/customer/customer.service.ts):',
  '  write  → data: { ...buildEncryptedCustomerPii({ phone, email, ... }) }',
  '  lookup → encryption on:  where: { restaurantId, phoneIndex: blindIndex(phone) }',
  '           encryption off: where: { restaurantId_phone: { restaurantId, phone } }',
  '',
  'If this is the plaintext EndCustomer domain rather than Customer, disregard —',
  'EndCustomer stores email/phoneNumber in the clear by design.',
);

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext: parts.join('\n'),
    },
  }),
);
process.exit(0);
