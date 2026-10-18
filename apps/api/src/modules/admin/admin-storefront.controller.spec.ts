import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { STOREFRONT_TAKEDOWN_REASONS } from '@ocopus/domain';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { AdminStorefrontController } from './admin-storefront.controller';
import { AdminTwoFactorGuard } from './admin-two-factor.guard';
import { AdminResetStorefrontDto } from './dto/admin-storefront.dto';

/**
 * GC4 "Reset guest page branding": super admin only (with 2FA), a reason code
 * on every call, and the platform audit row written inside the reset's
 * transaction with the keys and code only.
 */

const reflector = new Reflector();

describe('AdminStorefrontController: access', () => {
  it('is SUPER_ADMIN only (better-auth @Roles), behind the admin 2FA guard', () => {
    const roles = reflector.getAllAndOverride<string[]>('ROLES', [
      AdminStorefrontController.prototype.reset,
      AdminStorefrontController,
    ]);
    expect(roles).toEqual([USER_ROLES.SUPER_ADMIN]);
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      AdminStorefrontController,
    ) as unknown[];
    expect(guards).toContain(AdminTwoFactorGuard);
  });

  it('is not a business-member route (owners and managers have no say)', () => {
    expect(
      reflector.getAllAndOverride(BUSINESS_ROLES_KEY, [
        AdminStorefrontController.prototype.reset,
        AdminStorefrontController,
      ]),
    ).toBeUndefined();
  });
});

describe('AdminStorefrontController: reason code', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const meta = {
    type: 'body',
    metatype: AdminResetStorefrontDto,
  } as ArgumentMetadata;
  const run = (body: unknown) => pipe.transform(body, meta);

  it.each(STOREFRONT_TAKEDOWN_REASONS.filter((r) => r !== 'other'))(
    'accepts %s without a note',
    async (reasonCode) => {
      await expect(run({ reasonCode })).resolves.toMatchObject({ reasonCode });
    },
  );

  it('refuses a missing or unknown code', async () => {
    await expect(run({})).rejects.toBeDefined();
    await expect(run({ reasonCode: 'because' })).rejects.toBeDefined();
  });

  it('needs a real note for "other" (whitespace does not count)', async () => {
    await expect(run({ reasonCode: 'other' })).rejects.toBeDefined();
    await expect(
      run({ reasonCode: 'other', note: '     ' }),
    ).rejects.toBeDefined();
    await expect(
      run({ reasonCode: 'other', note: '  Ticket 4411  ' }),
    ).resolves.toMatchObject({ note: 'Ticket 4411' });
  });

  it('refuses unknown fields and an overlong note', async () => {
    await expect(
      run({ reasonCode: 'complaint', businessId: 'other-tenant' }),
    ).rejects.toBeDefined();
    await expect(
      run({ reasonCode: 'complaint', note: 'x'.repeat(501) }),
    ).rejects.toBeDefined();
  });
});

describe('AdminStorefrontController.reset', () => {
  function setup() {
    const audits: Record<string, unknown>[] = [];
    const tx = {
      platformAuditLog: {
        create: jest.fn((a: { data: Record<string, unknown> }) =>
          Promise.resolve(audits.push(a.data)),
        ),
      },
    };
    const storefront = {
      resetBranding: jest.fn(
        async (
          _id: string,
          _actor: string,
          audit: (t: unknown, keys: readonly string[]) => Promise<void>,
        ) => {
          await audit(tx, ['cover', 'announcement']);
          return { clearedKeys: ['cover', 'announcement'], version: 3 };
        },
      ),
    };
    const controller = new AdminStorefrontController(storefront as never);
    return { controller, storefront, audits };
  }
  const session = { user: { id: 'admin-1' } } as never;
  const req = { ip: '10.0.0.9', headers: { 'user-agent': 'jest' } } as never;

  it("resets the route's business only and returns the cleared keys", async () => {
    const { controller, storefront } = setup();
    const res = await controller.reset(
      'r-7',
      { reasonCode: 'phishing_or_malware' },
      session,
      req,
    );
    expect(res).toEqual({ clearedKeys: ['cover', 'announcement'], version: 3 });
    expect(storefront.resetBranding).toHaveBeenCalledWith(
      'r-7',
      'admin-1',
      expect.any(Function),
    );
  });

  it('writes one platform audit row: actor, business, reason code, cleared keys', async () => {
    const { controller, audits } = setup();
    await controller.reset(
      'r-7',
      { reasonCode: 'other', note: 'Ticket 4411' },
      session,
      req,
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorUserId: 'admin-1',
      action: 'admin.storefront.reset',
      targetType: 'business',
      targetId: 'r-7',
      restaurantId: 'r-7',
      reason: 'other: Ticket 4411',
      after: { reasonCode: 'other', clearedKeys: ['cover', 'announcement'] },
      ip: '10.0.0.9',
      userAgent: 'jest',
    });
  });

  it('uses the bare code as the reason when there is no note', async () => {
    const { controller, audits } = setup();
    await controller.reset('r-7', { reasonCode: 'complaint' }, session, req);
    expect(audits[0]?.reason).toBe('complaint');
  });
});
