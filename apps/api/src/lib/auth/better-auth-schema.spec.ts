import * as fs from 'fs';
import * as path from 'path';
import { Prisma } from '@prisma/client';
import { getAuthTables } from 'better-auth/db';
import {
  admin,
  emailOTP,
  openAPI,
  phoneNumber,
  twoFactor,
} from 'better-auth/plugins';
import { dodopayments } from '@dodopayments/better-auth';

/**
 * Better Auth's expected schema vs the Prisma schema.
 *
 * Better Auth selects and writes every field its core and plugins declare. A
 * field missing from Prisma fails at runtime (the adapter 500s every auth call
 * on that model), which is what the 1.7 upgrade did: `two_factor.verified`,
 * `failed_verification_count`, `locked_until` and `session.impersonatedBy`
 * were absent. This compares `getAuthTables()` for both instances (staff and
 * customer) with Prisma's DMMF, so an upgrade that adds a field fails here
 * instead of in production.
 *
 * The plugin lists below must match the configs; the last test checks that
 * every plugin imported by a config is covered here.
 */

const noop = async () => undefined;

const STAFF_PLUGINS = {
  openAPI: () => openAPI(),
  emailOTP: () => emailOTP({ sendVerificationOTP: noop }),
  admin: () => admin(),
  twoFactor: () => twoFactor({ issuer: 'x' }),
  dodopayments: () =>
    dodopayments({
      client: {} as never,
      createCustomerOnSignUp: true,
      use: [] as never,
    }),
};
const CUSTOMER_PLUGINS = {
  phoneNumber: () => phoneNumber({ sendOTP: noop }),
};

const STAFF_TABLES = getAuthTables({
  // Same as auth.config.ts: the device a session was signed in on (TAURI-03).
  session: {
    additionalFields: { deviceId: { type: 'string', required: false } },
  },
  plugins: Object.values(STAFF_PLUGINS).map((p) => p()),
} as never);
const CUSTOMER_TABLES = getAuthTables({
  user: { modelName: 'endCustomer' },
  session: {
    modelName: 'endCustomerSession',
    fields: { userId: 'endCustomerId' },
  },
  account: {
    modelName: 'endCustomerAccount',
    fields: { userId: 'endCustomerId' },
  },
  verification: { modelName: 'endCustomerVerification' },
  plugins: Object.values(CUSTOMER_PLUGINS).map((p) => p()),
} as never);

const prismaModels = new Map(
  Prisma.dmmf.datamodel.models.map((m) => [
    m.name[0].toLowerCase() + m.name.slice(1),
    new Map(m.fields.map((f) => [f.name, f])),
  ]),
);

const PRISMA_TYPE: Record<string, string[]> = {
  string: ['String'],
  boolean: ['Boolean'],
  date: ['DateTime'],
  number: ['Int', 'Float', 'BigInt', 'Decimal'],
};

function drift(tables: ReturnType<typeof getAuthTables>): string[] {
  const problems: string[] = [];
  for (const table of Object.values(tables)) {
    const model = prismaModels.get(table.modelName);
    if (!model) {
      problems.push(`missing model ${table.modelName}`);
      continue;
    }
    for (const [key, field] of Object.entries(table.fields)) {
      const name = field.fieldName ?? key;
      const prismaField = model.get(name);
      if (!prismaField) {
        problems.push(`${table.modelName}.${name} missing`);
        continue;
      }
      const allowed = PRISMA_TYPE[String(field.type)];
      if (allowed && !allowed.includes(prismaField.type)) {
        problems.push(
          `${table.modelName}.${name}: Better Auth ${String(field.type)}, Prisma ${prismaField.type}`,
        );
      }
    }
  }
  return problems;
}

describe('Better Auth schema matches Prisma', () => {
  it('staff instance (user, session, account, verification, twoFactor)', () => {
    expect(drift(STAFF_TABLES)).toEqual([]);
  });

  it('customer instance (endCustomer*)', () => {
    expect(drift(CUSTOMER_TABLES)).toEqual([]);
  });

  it('includes the 1.7 fields that broke auth', () => {
    const fields = (model: string) => [...prismaModels.get(model)!.keys()];
    expect(fields('twoFactor')).toEqual(
      expect.arrayContaining([
        'verified',
        'failedVerificationCount',
        'lockedUntil',
      ]),
    );
    expect(fields('session')).toContain('impersonatedBy');
  });

  it('covers every plugin the configs import', () => {
    const imported = (file: string) => {
      const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
      const names = new Set<string>();
      for (const m of src.matchAll(
        /import\s*\{([^}]*)\}\s*from\s*'(better-auth\/plugins|@dodopayments\/better-auth)'/g,
      )) {
        m[1]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .forEach((n) => names.add(n));
      }
      // Sub-plugins of dodopayments carry no schema.
      for (const n of ['checkout', 'portal', 'webhooks', 'usage']) {
        names.delete(n);
      }
      return [...names].sort();
    };
    expect(imported('auth.config.ts')).toEqual(
      Object.keys(STAFF_PLUGINS).sort(),
    );
    expect(imported('customer-auth.config.ts')).toEqual(
      Object.keys(CUSTOMER_PLUGINS).sort(),
    );
  });
});
