// `business.service.ts` imports `src/lib/common`, whose decorator barrel
// re-exports ESM-only Better Auth packages ts-jest cannot load (see
// business.service.spec.ts). The decorators are unreachable from these paths.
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
import { BadRequestException, ConflictException } from '@nestjs/common';
import { BusinessService } from './business.service';
import { UpdateBusinessSettingsDto } from './dto/business-settings.dto';

/**
 * `PATCH /business/:businessId/settings` (PRD 16, BE-SET-02/06).
 *
 * Contracts: malformed hours are a coded 400 and nothing is written; hours
 * are stored with normalised day keys; each save bumps only the sections it
 * touched, so a parallel editor of another section isn't told they are stale;
 * a stale version for a touched section is 409; and the concurrency envelope
 * (`expectedVersions`) never lands in the settings blob.
 */

const makeMocks = (settings: Record<string, unknown> = {}) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({ settings }),
      update: jest.fn(({ data }: any) =>
        Promise.resolve({ id: 'biz-1', slug: 'acme', ...data }),
      ),
    },
  };
  const prisma = {
    restaurant: { findUnique: jest.fn(), update: jest.fn() },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const auditLog = { create: jest.fn().mockResolvedValue(undefined) };
  const cache = {
    get: jest.fn().mockResolvedValue(undefined),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
  };
  const service = new BusinessService(
    prisma as any,
    {} as any, // cloudinaryService
    {} as any, // usageTrackingService
    auditLog as any,
    cache as any,
  );
  return { service, prisma, tx, auditLog };
};

const written = (tx: { restaurant: { update: jest.Mock } }) => {
  expect(tx.restaurant.update).toHaveBeenCalledTimes(1);
  return tx.restaurant.update.mock.calls[0][0].data.settings as Record<
    string,
    any
  >;
};

describe('BusinessService.updateSettings', () => {
  it('refuses malformed hours with 400 BUSINESS_HOURS_INVALID and writes nothing', async () => {
    const { service, prisma, tx, auditLog } = makeMocks();
    const err = await service
      .updateSettings(
        'biz-1',
        { businessHours: { Monday: { open: '09:00', close: '09:00' } } },
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'BUSINESS_HOURS_INVALID',
      details: { day: 'Monday', reason: 'same_open_close' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.restaurant.update).not.toHaveBeenCalled();
    expect(auditLog.create).not.toHaveBeenCalled();
  });

  it('refuses a non-weekday key with reason unknown_day', async () => {
    const { service, tx } = makeMocks();
    const err = await service
      .updateSettings(
        'biz-1',
        { businessHours: { Holiday: { open: '09:00', close: '17:00' } } },
        'u-1',
      )
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({
      code: 'BUSINESS_HOURS_INVALID',
      details: { day: 'Holiday', reason: 'unknown_day' },
    });
    expect(tx.restaurant.update).not.toHaveBeenCalled();
  });

  it('stores hours with normalised Monday…Sunday keys', async () => {
    const { service, tx } = makeMocks();
    await service.updateSettings(
      'biz-1',
      {
        businessHours: {
          monday: { open: '09:00', close: '17:00' },
          saturday: { open: '22:00', close: '02:00' },
          sunday: { open: '', close: '', isClosed: true },
        },
      },
      'u-1',
    );
    expect(written(tx).businessHours).toEqual({
      Monday: { open: '09:00', close: '17:00', isClosed: false },
      Saturday: { open: '22:00', close: '02:00', isClosed: false },
      Sunday: { open: '', close: '', isClosed: true },
    });
  });

  it('saving only businessHours bumps versions.hours only', async () => {
    const { service, tx } = makeMocks({
      currency: 'INR',
      versions: { hours: 2, defaults: 5, tax: 1 },
    });
    await service.updateSettings(
      'biz-1',
      { businessHours: { Monday: { open: '09:00', close: '17:00' } } },
      'u-1',
    );
    const s = written(tx);
    expect(s.versions).toEqual({ hours: 3, defaults: 5, tax: 1 });
    expect(s.currency).toBe('INR');
  });

  it('saving timezone + paymentMethods bumps defaults and paymentMethods', async () => {
    const { service, tx } = makeMocks({ versions: { hours: 2 } });
    await service.updateSettings(
      'biz-1',
      { timezone: 'Asia/Kolkata', paymentMethods: ['cash', 'upi'] },
      'u-1',
    );
    const call = tx.restaurant.update.mock.calls[0][0];
    expect(call.where).toEqual({ id: 'biz-1' });
    expect(call.data.settings.versions).toEqual({
      hours: 2,
      defaults: 1,
      paymentMethods: 1,
    });
    // Column mirrored from the blob.
    expect(call.data.timezone).toBe('Asia/Kolkata');
  });

  it('a stale expectedVersions.hours is 409 SETTINGS_CONFLICT for hours, nothing written', async () => {
    const { service, tx, auditLog } = makeMocks({ versions: { hours: 4 } });
    const err = await service
      .updateSettings(
        'biz-1',
        {
          businessHours: { Monday: { open: '09:00', close: '17:00' } },
          expectedVersions: { hours: 3 },
        },
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'SETTINGS_CONFLICT',
      details: { section: 'hours', currentVersion: 4 },
    });
    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT id FROM "restaurants" WHERE id = $1 FOR UPDATE',
      'biz-1',
    );
    expect(tx.restaurant.update).not.toHaveBeenCalled();
    expect(auditLog.create).not.toHaveBeenCalled();
  });

  it('ignores expectedVersions for a section the save does not touch', async () => {
    const { service, tx } = makeMocks({ versions: { hours: 9, defaults: 1 } });
    await service.updateSettings(
      'biz-1',
      { currency: 'INR', expectedVersions: { hours: 0, defaults: 1 } },
      'u-1',
    );
    expect(written(tx).versions).toEqual({ hours: 9, defaults: 2 });
  });

  it('never stores expectedVersions in the settings blob or audits it as a field', async () => {
    const { service, tx, auditLog } = makeMocks({ versions: { defaults: 1 } });
    await service.updateSettings(
      'biz-1',
      { taxRate: '5', expectedVersions: { defaults: 1 } },
      'u-1',
    );
    const s = written(tx);
    expect(s).not.toHaveProperty('expectedVersions');
    expect(s.taxRate).toBe('5');
    expect(auditLog.create.mock.calls[0][5]).toEqual({
      updatedFields: ['taxRate'],
    });
  });
});

describe('UpdateBusinessSettingsDto validation', () => {
  const invalidProps = async (body: Record<string, unknown>) =>
    (
      await validate(plainToInstance(UpdateBusinessSettingsDto, body), {
        whitelist: true,
        forbidNonWhitelisted: true,
      })
    ).map((e) => e.property);

  it.each([[['cash', 'bitcoin']], [[]], [['cash', 'cash']]])(
    'rejects paymentMethods %p',
    async (paymentMethods) => {
      expect(await invalidProps({ paymentMethods })).toEqual([
        'paymentMethods',
      ]);
    },
  );

  it('accepts paymentMethods ["cash", "upi"]', async () => {
    expect(await invalidProps({ paymentMethods: ['cash', 'upi'] })).toEqual([]);
  });

  it.each(['5', '12.5', '100', '0', '18.00'])(
    'accepts taxRate %p',
    async (taxRate) => {
      expect(await invalidProps({ taxRate })).toEqual([]);
    },
  );

  it.each(['101', '-1', '5.123', 'abc', '100.5'])(
    'rejects taxRate %p',
    async (taxRate) => {
      expect(await invalidProps({ taxRate })).toEqual(['taxRate']);
    },
  );

  it('rejects a negative or unknown expectedVersions entry', async () => {
    expect(await invalidProps({ expectedVersions: { hours: -1 } })).toEqual([
      'expectedVersions',
    ]);
    expect(await invalidProps({ expectedVersions: { tax: 1 } })).toEqual([
      'expectedVersions',
    ]);
  });
});

describe('BusinessService.updateSettings: the order board (BE-PUB-01, D1/D4)', () => {
  it('merges display key by key, so saving the switch keeps the window', async () => {
    const { service, tx } = makeMocks({
      palette: 'stone',
      display: { publicBoard: false, readyWindowMinutes: 10 },
    });
    await service.updateSettings(
      'biz-1',
      { display: { publicBoard: true } } as UpdateBusinessSettingsDto,
      'u-1',
    );
    const settings = written(tx);
    expect(settings.display).toEqual({
      publicBoard: true,
      readyWindowMinutes: 10,
    });
    expect(settings.palette).toBe('stone');
    expect(settings.versions.display).toBe(1);
  });

  it('starts display from nothing', async () => {
    const { service, tx } = makeMocks({});
    await service.updateSettings(
      'biz-1',
      { display: { readyWindowMinutes: 3 } } as UpdateBusinessSettingsDto,
      'u-1',
    );
    expect(written(tx).display).toEqual({ readyWindowMinutes: 3 });
  });

  it('409s a stale display version', async () => {
    const { service } = makeMocks({ versions: { display: 4 } });
    const err = await service
      .updateSettings(
        'biz-1',
        {
          display: { publicBoard: true },
          expectedVersions: { display: 3 },
        } as UpdateBusinessSettingsDto,
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
  });

  it.each([
    [{ publicBoard: 'yes' }],
    [{ readyWindowMinutes: 0 }],
    [{ readyWindowMinutes: 31 }],
    [{ readyWindowMinutes: 2.5 }],
  ])('rejects %p', async (display) => {
    const dto = plainToInstance(UpdateBusinessSettingsDto, { display });
    const errors = await validate(dto);
    expect(errors.map((e) => e.property)).toContain('display');
  });

  it('accepts every Settings choice', async () => {
    for (const readyWindowMinutes of [2, 3, 5, 10, 15, 30]) {
      const dto = plainToInstance(UpdateBusinessSettingsDto, {
        display: { publicBoard: true, readyWindowMinutes },
      });
      expect(await validate(dto)).toEqual([]);
    }
  });
});

describe('BusinessService.updateSettings: guest privacy (compliance PR-5)', () => {
  it('merges privacy key by key, so clearing the phone keeps the email', async () => {
    const { service, tx } = makeMocks({
      privacy: { contactEmail: 'a@b.test', contactPhone: '+91 98200 00000' },
    });
    await service.updateSettings(
      'biz-1',
      { privacy: { contactPhone: null } } as UpdateBusinessSettingsDto,
      'u-1',
    );
    const settings = written(tx);
    expect(settings.privacy).toEqual({
      contactEmail: 'a@b.test',
      contactPhone: null,
    });
    expect(settings.versions.privacy).toBe(1);
  });
});
