jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ForbiddenException } from '@nestjs/common';
import { UpdateBusinessSettingsDto } from './dto/business-settings.dto';
import { CreateBusinessSettingsDto } from './dto/create-business.dto';
import { BusinessController } from './business.controller';
import { withPalette } from './business.service';

/** Owner-chosen web palette stored in `settings.palette`. */

const invalidProps = async (
  cls: new () => object,
  body: Record<string, unknown>,
) =>
  (
    await validate(plainToInstance(cls, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    })
  ).map((e) => e.property);

describe('palette DTO validation', () => {
  it.each(['luna', 'ledger', 'graphite', 'stone'])(
    'accepts %s',
    async (palette) => {
      expect(
        await invalidProps(UpdateBusinessSettingsDto, { palette }),
      ).toEqual([]);
      expect(
        await invalidProps(CreateBusinessSettingsDto, {
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          palette,
        }),
      ).toEqual([]);
    },
  );

  it.each([['neon'], [''], [1]])('rejects %p', async (palette) => {
    expect(await invalidProps(UpdateBusinessSettingsDto, { palette })).toEqual([
      'palette',
    ]);
  });
});

describe('PATCH /business/:businessId/settings palette role rule', () => {
  const makeController = (role: string) => {
    const businessService = {
      updateSettings: jest.fn().mockResolvedValue({}),
    };
    return {
      controller: new BusinessController(
        businessService as never,
        {} as never,
        {} as never,
      ),
      businessService,
      membership: { role } as never,
    };
  };
  const session = { user: { id: 'u-1' } } as never;

  it('a manager changing the palette gets 403 ROLE_REQUIRED and nothing is saved', async () => {
    const { controller, businessService, membership } =
      makeController('manager');
    const err = await controller
      .updateSettings('b-1', { palette: 'stone' }, session, membership)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: 'ROLE_REQUIRED',
      details: {
        requiredRoles: ['restaurant_owner', 'franchise_owner', 'super_admin'],
      },
    });
    expect(businessService.updateSettings).not.toHaveBeenCalled();
  });

  it('a manager can still save other settings', async () => {
    const { controller, businessService, membership } =
      makeController('manager');
    await controller.updateSettings(
      'b-1',
      { timezone: 'UTC' },
      session,
      membership,
    );
    expect(businessService.updateSettings).toHaveBeenCalled();
  });

  it.each(['restaurant_owner', 'franchise_owner'])(
    '%s can change it',
    async (role) => {
      const { controller, businessService, membership } = makeController(role);
      await controller.updateSettings(
        'b-1',
        { palette: 'graphite' },
        session,
        membership,
      );
      expect(businessService.updateSettings).toHaveBeenCalledWith(
        'b-1',
        { palette: 'graphite' },
        'u-1',
      );
    },
  );
});

describe('withPalette (list and context responses)', () => {
  it('defaults an unset or unknown palette to luna, keeping other settings', () => {
    expect(withPalette({ settings: { taxRate: '5' } }).settings).toEqual({
      taxRate: '5',
      palette: 'luna',
    });
    expect(withPalette({ settings: { palette: 'neon' } }).settings).toEqual({
      palette: 'luna',
    });
    expect(withPalette({ settings: null }).settings).toEqual({
      palette: 'luna',
    });
  });

  it('keeps a chosen palette', () => {
    expect(withPalette({ settings: { palette: 'stone' } }).settings).toEqual({
      palette: 'stone',
    });
  });
});

describe('guest privacy settings (compliance PR-5)', () => {
  const makeController = (role: string) => {
    const businessService = { updateSettings: jest.fn().mockResolvedValue({}) };
    return {
      controller: new BusinessController(
        businessService as never,
        {} as never,
        {} as never,
      ),
      businessService,
      membership: { role } as never,
    };
  };
  const session = { user: { id: 'u-1' } } as never;

  it('accepts an email, phone and https notice URL, and null to clear', async () => {
    expect(
      await invalidProps(UpdateBusinessSettingsDto, {
        privacy: {
          contactEmail: 'privacy@spice.test',
          contactPhone: '+91 98200 00000',
          noticeUrl: 'https://spice.test/privacy',
        },
      }),
    ).toEqual([]);
    expect(
      await invalidProps(UpdateBusinessSettingsDto, {
        privacy: { contactEmail: null, contactPhone: null, noticeUrl: null },
      }),
    ).toEqual([]);
  });

  it.each([
    [{ contactEmail: 'not-an-email' }],
    [{ contactPhone: 'call me' }],
    [{ noticeUrl: 'http://spice.test/privacy' }],
    [{ noticeUrl: 'javascript:alert(1)' }],
  ])('rejects %p', async (privacy) => {
    expect(await invalidProps(UpdateBusinessSettingsDto, { privacy })).toEqual([
      'privacy',
    ]);
  });

  it('a manager changing it gets 403 ROLE_REQUIRED', async () => {
    const { controller, businessService, membership } =
      makeController('manager');
    const err = await controller
      .updateSettings(
        'b-1',
        { privacy: { contactEmail: 'x@y.test' } },
        session,
        membership,
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(businessService.updateSettings).not.toHaveBeenCalled();
  });

  it('an owner can set it', async () => {
    const { controller, businessService, membership } =
      makeController('restaurant_owner');
    await controller.updateSettings(
      'b-1',
      { privacy: { contactEmail: 'x@y.test' } },
      session,
      membership,
    );
    expect(businessService.updateSettings).toHaveBeenCalled();
  });
});

describe('staff return limit (RX-19)', () => {
  const errors = async (v: unknown) =>
    (
      await validate(
        plainToInstance(UpdateBusinessSettingsDto, { staffReturnLimit: v }),
      )
    ).map((e) => e.property);
  const makeController = (role: string) => {
    const businessService = { updateSettings: jest.fn().mockResolvedValue({}) };
    return {
      controller: new BusinessController(
        businessService as never,
        {} as never,
        {} as never,
      ),
      businessService,
      membership: { role } as never,
    };
  };
  const session = { user: { id: 'u-1' } } as never;

  it('takes an amount with two decimals, 0 and null; refuses negative, three decimals or a string', async () => {
    expect(await errors(2000)).toEqual([]);
    expect(await errors(1499.5)).toEqual([]);
    expect(await errors(0)).toEqual([]);
    expect(await errors(null)).toEqual([]);
    expect(await errors(-1)).toEqual(['staffReturnLimit']);
    expect(await errors(1.005)).toEqual(['staffReturnLimit']);
    expect(await errors('500')).toEqual(['staffReturnLimit']);
    expect(await errors(10_000_001)).toEqual(['staffReturnLimit']);
  });

  it('a manager setting it gets 403 ROLE_REQUIRED and nothing is saved', async () => {
    const { controller, businessService, membership } =
      makeController('manager');
    const err = await controller
      .updateSettings('b-1', { staffReturnLimit: 5000 }, session, membership)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: 'ROLE_REQUIRED',
    });
    expect(businessService.updateSettings).not.toHaveBeenCalled();
  });

  it('an owner sets it', async () => {
    const { controller, businessService, membership } =
      makeController('restaurant_owner');
    await controller.updateSettings(
      'b-1',
      { staffReturnLimit: 2000 },
      session,
      membership,
    );
    expect(businessService.updateSettings).toHaveBeenCalledWith(
      'b-1',
      { staffReturnLimit: 2000 },
      'u-1',
    );
  });
});

describe('cashDrawerRequired setting (CQ-3, PD-20)', () => {
  const errors = async (v: unknown) =>
    (
      await validate(
        plainToInstance(UpdateBusinessSettingsDto, { cashDrawerRequired: v }),
      )
    ).map((e) => e.property);
  const makeController = (role: string) => {
    const businessService = { updateSettings: jest.fn().mockResolvedValue({}) };
    return {
      controller: new BusinessController(
        businessService as never,
        {} as never,
        {} as never,
      ),
      businessService,
      membership: { role } as never,
    };
  };
  const session = { user: { id: 'u-1' } } as never;

  it('takes a boolean only', async () => {
    expect(await errors(true)).toEqual([]);
    expect(await errors(false)).toEqual([]);
    expect(await errors('false')).toEqual(['cashDrawerRequired']);
    expect(await errors(0)).toEqual(['cashDrawerRequired']);
  });

  it('a manager turning it off gets 403 ROLE_REQUIRED and nothing is saved', async () => {
    const { controller, businessService, membership } =
      makeController('manager');
    const err = await controller
      .updateSettings('b-1', { cashDrawerRequired: false }, session, membership)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: 'ROLE_REQUIRED',
    });
    expect(businessService.updateSettings).not.toHaveBeenCalled();
  });

  it('an owner sets it', async () => {
    const { controller, businessService, membership } =
      makeController('restaurant_owner');
    await controller.updateSettings(
      'b-1',
      { cashDrawerRequired: false },
      session,
      membership,
    );
    expect(businessService.updateSettings).toHaveBeenCalledWith(
      'b-1',
      { cashDrawerRequired: false },
      'u-1',
    );
  });
});
