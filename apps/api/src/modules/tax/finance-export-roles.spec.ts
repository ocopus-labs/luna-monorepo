// Every finance export, for every role that may read the books (finance-brief
// §3, D3): MANAGER+ and ACCOUNTANT download every export; STAFF none. Read
// off the real controllers' @BusinessRoles metadata, which is also what the
// capability manifest is generated from.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/payment/payment.service', () => ({
  PaymentService: class PaymentService {},
}));
jest.mock('src/modules/expense/expense.service', () => ({
  ExpenseService: class ExpenseService {},
}));

import 'reflect-metadata';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { TaxController } from './tax.controller';
import { AccountingController } from 'src/modules/accounting/accounting.controller';
import { PaymentController } from 'src/modules/payment/payment.controller';
import { ExpenseController } from 'src/modules/expense/expense.controller';

const rolesOf = (proto: object, handler: string): string[] => {
  const fn = (proto as Record<string, object>)[handler];
  for (const key of Reflect.getMetadataKeys(fn)) {
    const v = Reflect.getMetadata(key, fn);
    if (Array.isArray(v) && v.includes(USER_ROLES.MANAGER)) return v;
  }
  return [];
};

const EXPORTS: Array<[string, object, string]> = [
  ['GST summary', TaxController.prototype, 'getGstSummary'],
  ['tax return export', TaxController.prototype, 'exportReport'],
  ['accounting: generate', AccountingController.prototype, 'createExport'],
  ['accounting: history', AccountingController.prototype, 'getExports'],
  ['accounting: download', AccountingController.prototype, 'downloadExport'],
  ['payments export', PaymentController.prototype, 'exportPayments'],
  ['expenses export', ExpenseController.prototype, 'exportExpenses'],
];

describe.each(EXPORTS)('%s', (_name, proto, handler) => {
  const roles = rolesOf(proto, handler);

  it('admits ACCOUNTANT (D3) and every role from MANAGER up', () => {
    expect(roles).toEqual(
      expect.arrayContaining([
        USER_ROLES.ACCOUNTANT,
        USER_ROLES.MANAGER,
        USER_ROLES.RESTAURANT_OWNER,
        USER_ROLES.FRANCHISE_OWNER,
      ]),
    );
  });

  it('refuses STAFF', () => {
    expect(roles).not.toContain(USER_ROLES.STAFF);
  });
});

describe('tax settings stay MANAGER+ (no ACCOUNTANT)', () => {
  it.each([
    'getSettings',
    'updateSettings',
    'getRegimes',
    'validateRegistration',
  ])('%s', (handler) => {
    const roles = rolesOf(TaxController.prototype, handler);
    expect(roles).toContain(USER_ROLES.MANAGER);
    expect(roles).not.toContain(USER_ROLES.ACCOUNTANT);
    expect(roles).not.toContain(USER_ROLES.STAFF);
  });
});
