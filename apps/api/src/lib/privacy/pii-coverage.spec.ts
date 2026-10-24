import { readFileSync } from 'fs';
import { join } from 'path';
import {
  DSR_ERASE_MAP,
  DSR_EXPORT_MAP,
  PII_COVERAGE_ALLOWLIST,
  type CoverageRef,
} from './pii-coverage';

/**
 * The PII-model coverage test (compliance PR-4). Enumerates every Prisma
 * model holding personal data straight from `prisma/schema.prisma` and
 * fails when one is in neither the export map nor the erase map (nor the
 * commented allowlist), when an entry is stale, or when a cited file doesn't
 * touch the model. A new table with a phone or a user id can't ship without
 * someone deciding how a data-subject request reaches it.
 */

const apiRoot = join(__dirname, '..', '..', '..');
const schema = readFileSync(join(apiRoot, 'prisma', 'schema.prisma'), 'utf8');

/** Field names that identify or contact a person. */
const PII_FIELD =
  /^(email|phone|phoneNumber|name|customerName|customerPhone|customerEmail|customerAddress|customerInfo|deliveryAddress|billingAddress|billingLegalName|billingAddressLine1|recipient|addressEnc|address|ipAddress|userAgent|lastUsedIp|taxId|staffName|contactName|contactPhone|contactEmail|emailEnc|nameEnc|messageEnc|identifier|buyer|endpoint|tokenCiphertext|parts|input|output|feedback|comment|reason|image)$/;
/** Keys to a person (a user, a guest, an end-customer, a staff membership). */
const PERSON_KEY =
  /^(userId|customerId|endCustomerId|billingUserId|approverUserId|requestedByUserId|businessUserId|staffId|actorUserId|acceptedByUserId|subjectId)$/;
/**
 * Fields named like PII that aren't, per model (a dish's `name`, a reason
 * code). Keep it short and specific.
 */
const NOT_PII: Readonly<Record<string, readonly string[]>> = {};

interface Model {
  name: string;
  table: string;
  fields: string[];
}

function models(): Model[] {
  const out: Model[] = [];
  for (const m of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    const body = m[2];
    // Scalar fields only (`name Type…` with a built-in type).
    const fields = body
      .split('\n')
      .map((l) => l.trim())
      .filter((l) =>
        /^\w+\s+(String|Int|Boolean|DateTime|Json|Decimal|Float|BigInt|Bytes)\b/.test(
          l,
        ),
      )
      .map((l) => l.split(/\s+/)[0]);
    const table = /@@map\("([^"]+)"\)/.exec(body)?.[1] ?? m[1];
    out.push({ name: m[1], table, fields });
  }
  return out;
}

function piiModels(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of models()) {
    const skip = new Set(NOT_PII[m.name] ?? []);
    const hits = m.fields.filter(
      (f) => !skip.has(f) && (PII_FIELD.test(f) || PERSON_KEY.test(f)),
    );
    // `name` alone (a dish, a station, a plan) is not enough: it counts with
    // another person signal, or on the identity models.
    const strong = hits.filter(
      (f) => f !== 'name' && f !== 'reason' && f !== 'comment' && f !== 'image',
    );
    if (strong.length > 0) out.set(m.name, hits);
  }
  return out;
}

const camel = (model: string) => model[0].toLowerCase() + model.slice(1);
const source = (file: string) =>
  readFileSync(join(apiRoot, 'src', file), 'utf8');

function proves(model: string, ref: CoverageRef): boolean {
  const text = source(ref.file);
  const needle = ref.evidence ?? `.${camel(model)}.`;
  return text.includes(needle);
}

describe('PII-model coverage (compliance PR-4)', () => {
  const found = piiModels();
  const schemaModels = new Set(models().map((m) => m.name));

  it('finds the personal-data models in the schema (sanity)', () => {
    for (const m of [
      'User',
      'Customer',
      'EndCustomer',
      'Reservation',
      'WaitlistEntry',
      'Order',
      'ConsentRecord',
    ]) {
      expect(found.has(m)).toBe(true);
    }
    // A catalogue table is not personal data.
    expect(found.has('CatalogHead')).toBe(false);
  });

  it('every personal-data model is in the export map, the erase map or the allowlist', () => {
    const missing = [...found.keys()].filter(
      (m) =>
        !(m in DSR_EXPORT_MAP) &&
        !(m in DSR_ERASE_MAP) &&
        !(m in PII_COVERAGE_ALLOWLIST),
    );
    // A failure lists the model and the fields that made it personal data:
    // add it to an export path, an erase path, or (with a reason) the
    // allowlist in src/lib/privacy/pii-coverage.ts.
    expect(missing.map((m) => `${m} (${found.get(m)!.join(', ')})`)).toEqual(
      [],
    );
  });

  it('no allowlisted model is also mapped, and every reason is written down', () => {
    for (const [m, reason] of Object.entries(PII_COVERAGE_ALLOWLIST)) {
      expect([m, m in DSR_EXPORT_MAP || m in DSR_ERASE_MAP]).toEqual([
        m,
        false,
      ]);
      expect(reason.length).toBeGreaterThan(10);
    }
  });

  it('every entry names a model that still exists', () => {
    const stale = [
      ...Object.keys(DSR_EXPORT_MAP),
      ...Object.keys(DSR_ERASE_MAP),
      ...Object.keys(PII_COVERAGE_ALLOWLIST),
    ].filter((m) => !schemaModels.has(m));
    expect(stale).toEqual([]);
  });

  it('every cited file actually reads or writes the model', () => {
    const unproven: string[] = [];
    for (const [kind, map] of [
      ['export', DSR_EXPORT_MAP],
      ['erase', DSR_ERASE_MAP],
    ] as const) {
      for (const [model, refs] of Object.entries(map)) {
        expect(refs.length).toBeGreaterThan(0);
        for (const ref of refs) {
          if (!proves(model, ref))
            unproven.push(
              `${kind} ${model} → ${ref.file} (${ref.evidence ?? `.${camel(model)}.`})`,
            );
        }
      }
    }
    expect(unproven).toEqual([]);
  });

  it('the guest identity models are both exported and erased', () => {
    for (const m of [
      'Customer',
      'Reservation',
      'WaitlistEntry',
      'Delivery',
      'ReceiptDelivery',
      'CustomerConsent',
      'LoyaltyAccount',
    ]) {
      expect([m, m in DSR_EXPORT_MAP, m in DSR_ERASE_MAP]).toEqual([
        m,
        true,
        true,
      ]);
    }
    for (const m of [
      'User',
      'ConsentRecord',
      'AgentConsent',
      'Session',
      'Device',
      'PushSubscription',
      'ApiKey',
    ]) {
      expect([m, m in DSR_EXPORT_MAP, m in DSR_ERASE_MAP]).toEqual([
        m,
        true,
        true,
      ]);
    }
  });
});
