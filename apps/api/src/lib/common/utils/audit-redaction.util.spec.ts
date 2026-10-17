import { readFileSync } from 'fs';
import { Prisma } from '@prisma/client';
import {
  auditRedactionHandlers,
  createAuditRedactionExtension,
} from 'src/lib/tenant/audit-redaction-extension';
import { join } from 'path';
import {
  AUDIT_REDACTED,
  TENANT_AUDIT_PII_KEYS,
  redactAuditDetails,
  scrubContactDetails,
} from './audit-redaction.util';
import { withImpersonator } from 'src/lib/tenant/impersonation-audit-extension';

/**
 * Compliance PR-1: tenant audit rows keep the facts (what, which order,
 * which item) and lose guest and staff contact details.
 */
describe('redactAuditDetails', () => {
  it('redacts the QR/online order create details that leaked a guest name', () => {
    expect(
      redactAuditDetails({
        orderNumber: 'ORD-1',
        orderSource: 'customer_qr',
        customerName: 'Priya',
        tableNumber: '4',
        total: 420,
      }),
    ).toEqual({
      orderNumber: 'ORD-1',
      orderSource: 'customer_qr',
      customerName: AUDIT_REDACTED,
      tableNumber: '4',
      total: 420,
    });
  });

  it('keeps business fields a pattern filter would wipe', () => {
    const details = {
      itemName: 'Dosa',
      tableName: 'Patio',
      categoryName: 'Mains',
      taxAmount: 12,
      tip: 20,
      name: 'Masala Dosa',
      apiKeyName: 'Kitchen display',
      shipping: 0,
    };
    expect(redactAuditDetails(details)).toEqual(details);
  });

  it('walks nested objects and arrays, case-insensitively', () => {
    expect(
      redactAuditDetails({
        before: { Phone: '+919876543210', status: 'open' },
        guests: [{ Email: 'a@b.test', seats: 2 }],
        customerInfo: { name: 'Priya', phone: '98765' },
      }),
    ).toEqual({
      before: { Phone: AUDIT_REDACTED, status: 'open' },
      guests: [{ Email: AUDIT_REDACTED, seats: 2 }],
      customerInfo: AUDIT_REDACTED,
    });
  });

  it('leaves null, empty and non-object input alone', () => {
    expect(redactAuditDetails(null)).toBeNull();
    expect(redactAuditDetails(undefined)).toBeUndefined();
    expect(redactAuditDetails('text')).toBe('text');
    expect(redactAuditDetails({ email: null, phone: '' })).toEqual({
      email: null,
      phone: '',
    });
  });

  it('passes Decimals, Dates and Prisma nulls through untouched', () => {
    const amount = new Prisma.Decimal('12.50');
    const at = new Date('2026-10-17T00:00:00Z');
    const out = redactAuditDetails({ amount, at, phone: '98765' });
    expect(out.amount).toBe(amount);
    expect(out.at).toBe(at);
    expect(out.phone).toBe(AUDIT_REDACTED);
    expect(redactAuditDetails(Prisma.JsonNull)).toBe(Prisma.JsonNull);
    expect(redactAuditDetails(Prisma.DbNull)).toBe(Prisma.DbNull);
  });

  it('the Prisma extension redacts create, createMany and upsert data', async () => {
    expect(typeof createAuditRedactionExtension()).toBe('function');
    const ops = auditRedactionHandlers;
    const seen: unknown[] = [];
    const query = (a: never) => {
      seen.push(a);
      return Promise.resolve(a);
    };
    await ops.create({
      args: { data: { details: { customerName: 'A' } } },
      query,
    });
    await ops.createMany({
      args: {
        data: [{ details: { email: 'a@b.in' } }, { details: { ok: 1 } }],
      },
      query,
    });
    await ops.upsert({
      args: {
        where: { id: 'x' },
        create: { details: { phone: '1' } },
        update: { details: { address: 'y' } },
      },
      query,
    });
    expect(seen).toEqual([
      { data: { details: { customerName: AUDIT_REDACTED } } },
      {
        data: [{ details: { email: AUDIT_REDACTED } }, { details: { ok: 1 } }],
      },
      {
        where: { id: 'x' },
        create: { details: { phone: AUDIT_REDACTED } },
        update: { details: { address: AUDIT_REDACTED } },
      },
    ]);
  });

  it('runs after the impersonator stamp without touching it', () => {
    const stamped = withImpersonator({ details: { customerName: 'X' } });
    expect(redactAuditDetails(stamped.details)).toEqual({
      customerName: AUDIT_REDACTED,
    });
  });

  it('the backfill migration redacts exactly the same keys', () => {
    const sql = readFileSync(
      join(
        __dirname,
        '../../../../prisma/migrations/20261125100000_compliance_stop_leaks/migration.sql',
      ),
      'utf8',
    );
    const arrays = [...sql.matchAll(/ARRAY\[([^\]]+)\]/g)].map((m) =>
      [...m[1].matchAll(/'([a-z]+)'/g)].map((k) => k[1]).sort(),
    );
    expect(arrays.length).toBeGreaterThanOrEqual(2);
    const expected = [...TENANT_AUDIT_PII_KEYS].sort();
    for (const keys of arrays) expect(keys).toEqual(expected);
  });
});

describe('scrubContactDetails (compliance PR-6: append-only free text)', () => {
  it('takes out emails and phone-like runs and caps the length', () => {
    expect(
      scrubContactDetails(
        'Customer priya@example.com (+91 98765 43210) not found',
      ),
    ).toBe('Customer [email] ([number]) not found');
    expect(scrubContactDetails('x'.repeat(300))).toHaveLength(200);
    expect(scrubContactDetails('order 42 failed')).toBe('order 42 failed');
  });
});
