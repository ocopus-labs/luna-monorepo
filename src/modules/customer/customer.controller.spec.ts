import { Reflector } from '@nestjs/core';
import { CustomerController } from './customer.controller';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

/**
 * Who may read a customer's personal data.
 *
 * Six endpoints here carried no `@BusinessRoles` at all, and
 * `BusinessAccessGuard` treats absent metadata as "no restriction" — so any
 * member of the business, VIEWER included, could list every customer, look one
 * up by phone, and read the insights panel. All three return PII decrypted from
 * AES-256-GCM on the way out.
 *
 * These assert the metadata the guard actually resolves, using the same
 * `getAllAndOverride([handler, class])` lookup it performs, rather than
 * re-testing the guard. A handler added without a decorator now inherits the
 * class floor instead of inheriting nothing.
 */

const reflector = new Reflector();

/** Exactly what `checkRolesAndPermissions` reads for a given handler. */
function rolesFor(method: keyof CustomerController): string[] | undefined {
  return reflector.getAllAndOverride<string[]>(BUSINESS_ROLES_KEY, [
    CustomerController.prototype[method],
    CustomerController,
  ]);
}

/** Every route on the controller, so a new one cannot slip past unlisted. */
const ALL_ROUTES = [
  'create',
  'findAll',
  'getStats',
  'getInsights',
  'exportCsv',
  'findByPhone',
  'findById',
  'findWithOrders',
  'update',
  'delete',
] as const;

/** The routes whose response contains decrypted customer PII. */
const PII_ROUTES = [
  'create',
  'findAll',
  'getInsights',
  'exportCsv',
  'findByPhone',
  'findById',
  'findWithOrders',
  'update',
] as const;

describe('CustomerController — role metadata', () => {
  it.each(ALL_ROUTES)('%s requires a role at all', (method) => {
    // The bug in one assertion: `undefined` here means the guard applies no
    // restriction whatsoever.
    const roles = rolesFor(method);
    expect(roles).toBeDefined();
    expect(roles?.length).toBeGreaterThan(0);
  });

  it.each(PII_ROUTES)('%s is closed to a viewer', (method) => {
    expect(rolesFor(method)).not.toContain(USER_ROLES.VIEWER);
  });

  it.each(PII_ROUTES)('%s is closed to an accountant', (method) => {
    // ACCOUNTANT's remit is billing and expenses. It holds no customer
    // permission, so it has no business reading the customer book either.
    expect(rolesFor(method)).not.toContain(USER_ROLES.ACCOUNTANT);
  });

  it.each(PII_ROUTES)('%s is open to a manager', (method) => {
    // The other half of the guard: locking it down must not lock out the
    // people who run the business.
    expect(rolesFor(method)).toContain(USER_ROLES.MANAGER);
  });

  describe('the till', () => {
    // STAFF operates the POS customer picker, which searches by phone, and can
    // already create and update customers. Excluding it would break checkout.
    it.each([
      'create',
      'findAll',
      'findByPhone',
      'findById',
      'update',
    ] as const)('leaves %s open to staff', (method) => {
      expect(rolesFor(method)).toContain(USER_ROLES.STAFF);
    });

    it.each(['exportCsv', 'delete'] as const)(
      'keeps %s away from staff',
      (method) => {
        // Bulk extraction to a file, and destroying a record, are not till
        // work — a narrower set than the class default on purpose.
        expect(rolesFor(method)).not.toContain(USER_ROLES.STAFF);
      },
    );
  });

  describe('stats', () => {
    // Four counts, no personal data. The one endpoint the analytics roles keep,
    // because both hold `analytics:view` and a dashboard tile showing a
    // customer count should not require permission to read the customers.
    it.each([USER_ROLES.VIEWER, USER_ROLES.ACCOUNTANT])(
      'stays open to %s',
      (role) => {
        expect(rolesFor('getStats')).toContain(role);
      },
    );

    it('is the only route those roles can reach', () => {
      const reachable = ALL_ROUTES.filter((method) =>
        rolesFor(method)?.includes(USER_ROLES.VIEWER),
      );
      expect(reachable).toEqual(['getStats']);
    });
  });
});
