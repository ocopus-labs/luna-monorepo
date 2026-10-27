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
import { BadRequestException } from '@nestjs/common';
import { BusinessService, prepareSettingsChanges } from './business.service';
import { CreateBusinessSettingsDto } from './dto/create-business.dto';
import { UpdateBusinessDto } from './dto/update-business.dto';

/**
 * `PATCH /business/:businessId` with a nested `settings` object (BE-SET-06).
 * The older nested path must get the same checks and version bumps as
 * `PATCH …/settings`, or it becomes the way round them: malformed hours that
 * the settings endpoint refuses would land through here, and a save here
 * would not move the section version, so a versioned editor would overwrite
 * it unseen.
 */

const BUSINESS_ROW = {
  id: 'biz-1',
  slug: 'acme',
  type: 'restaurant',
  franchiseId: null,
};

const makeMocks = (settings: Record<string, unknown> = {}) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    business: {
      findUnique: jest.fn().mockResolvedValue({ settings }),
      update: jest.fn(({ data }: any) =>
        Promise.resolve({ ...BUSINESS_ROW, ...data }),
      ),
    },
  };
  const prisma = {
    business: {
      // findByIdOrFail and the access-cache bust read outside the tx.
      findUnique: jest.fn().mockResolvedValue({ ...BUSINESS_ROW, settings }),
      update: jest.fn(),
    },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    franchise: { findMany: jest.fn().mockResolvedValue([]) },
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
    {} as any,
    {} as any,
    auditLog as any,
    cache as any,
  );
  return { service, prisma, tx, auditLog };
};

type Mocks = ReturnType<typeof makeMocks>;

const written = (m: Mocks) => {
  expect(m.tx.business.update).toHaveBeenCalledTimes(1);
  const call = m.tx.business.update.mock.calls[0][0];
  expect(call.where).toEqual({ id: 'biz-1' });
  return call.data;
};

const expectNothingWritten = (m: Mocks) => {
  expect(m.prisma.$transaction).not.toHaveBeenCalled();
  expect(m.tx.business.update).not.toHaveBeenCalled();
  expect(m.prisma.business.update).not.toHaveBeenCalled();
  expect(m.auditLog.create).not.toHaveBeenCalled();
};

describe('BusinessService.update with nested settings', () => {
  it('refuses malformed nested hours with 400 BUSINESS_HOURS_INVALID, nothing written', async () => {
    const m = makeMocks();
    const err = await m.service
      .update(
        'biz-1',
        {
          settings: {
            businessHours: { funday: { open: '09:00', close: '17:00' } },
          },
        } as any,
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'BUSINESS_HOURS_INVALID',
      details: { day: 'funday', reason: 'unknown_day' },
    });
    expectNothingWritten(m);
  });

  it('stores nested hours normalised and bumps versions.hours', async () => {
    const m = makeMocks({ versions: { hours: 1 } });
    await m.service.update(
      'biz-1',
      {
        settings: {
          businessHours: { monday: { open: '09:00', close: '17:00' } },
        },
      } as any,
      'u-1',
    );
    const data = written(m);
    expect(data.settings.businessHours).toEqual({
      Monday: { open: '09:00', close: '17:00', isClosed: false },
    });
    expect(data.settings.versions).toEqual({ hours: 2 });
  });

  it('nested {timezone, currency} bumps versions.defaults only, under the row lock', async () => {
    const m = makeMocks({
      taxRate: '5',
      paymentCredentials: { stripe: { enabled: true } },
      versions: { defaults: 3, hours: 2, identity: 1 },
    });
    await m.service.update(
      'biz-1',
      { settings: { timezone: 'Asia/Kolkata', currency: 'INR' } },
      'u-1',
    );
    expect(m.tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT id FROM "businesses" WHERE id = $1 FOR UPDATE',
      'biz-1',
    );
    const data = written(m);
    expect(data.settings.versions).toEqual({
      defaults: 4,
      hours: 2,
      identity: 1,
    });
    // Merged, not replaced; columns mirrored.
    expect(data.settings.paymentCredentials).toEqual({
      stripe: { enabled: true },
    });
    expect(data.settings.taxRate).toBe('5');
    expect(data.currency).toBe('INR');
    expect(data.timezone).toBe('Asia/Kolkata');
  });

  it('identity fields plus nested settings bump both identity and the nested section', async () => {
    const m = makeMocks({ versions: { identity: 2, defaults: 1 } });
    await m.service.update(
      'biz-1',
      {
        name: 'Acme Two',
        expectedVersion: 2,
        settings: { currency: 'INR' },
      } as any,
      'u-1',
    );
    const data = written(m);
    expect(data.name).toBe('Acme Two');
    expect(data.settings.versions).toEqual({ identity: 3, defaults: 2 });
  });

  it('refuses an identity expectedVersion without identity fields (400), nothing written', async () => {
    const m = makeMocks({ versions: { identity: 2 } });
    const err = await m.service
      .update(
        'biz-1',
        { expectedVersion: 2, settings: { currency: 'INR' } } as any,
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expectNothingWritten(m);
  });
});

describe('prepareSettingsChanges', () => {
  it('returns each touched section once and ignores non-section and undefined keys', () => {
    expect(
      prepareSettingsChanges({
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        taxRate: '5',
        paymentMethods: ['cash'],
        palette: undefined,
        somethingElse: 1,
      }).sort(),
    ).toEqual(['defaults', 'paymentMethods']);
  });
});

describe('CreateBusinessSettingsDto validation', () => {
  const invalidProps = async (body: Record<string, unknown>) =>
    (
      await validate(
        plainToInstance(CreateBusinessSettingsDto, {
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          ...body,
        }),
        { whitelist: true, forbidNonWhitelisted: true },
      )
    ).map((e) => e.property);

  it.each(['-5', '101', '5.123', 'abc'])(
    'rejects taxRate %p',
    async (taxRate) => {
      expect(await invalidProps({ taxRate })).toEqual(['taxRate']);
    },
  );

  it.each([[['bitcoin']], [[]], [['cash', 'cash']]])(
    'rejects paymentMethods %p',
    async (paymentMethods) => {
      expect(await invalidProps({ paymentMethods })).toEqual([
        'paymentMethods',
      ]);
    },
  );

  it('accepts a valid taxRate and tender list', async () => {
    expect(
      await invalidProps({ taxRate: '12.5', paymentMethods: ['cash', 'upi'] }),
    ).toEqual([]);
  });
});

/**
 * CH-3b: `update` no longer runs the RX-08 warehouse public-board check. It
 * could never fire: the nested settings DTO has no `display`, so the global
 * `ValidationPipe({ whitelist: true })` strips it before the service runs,
 * and the board is switched only by `PATCH …/settings`, which keeps the
 * check (business.service.spec RX-08). This pins the boundary that makes it
 * so: if `display` is ever added to the nested DTO, this fails and the check
 * must come back to `update`.
 */
describe('PATCH /business/:id nested settings cannot carry the order board (RX-08, CH-3b)', () => {
  it('the whitelist strips `display` from the nested settings', async () => {
    const dto = plainToInstance(UpdateBusinessDto, {
      settings: {
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        display: { publicBoard: true },
      },
    });
    const errors = await validate(dto, { whitelist: true });
    expect(errors).toEqual([]);
    expect(dto.settings).toBeDefined();
    expect(dto.settings).not.toHaveProperty('display');
  });

  it('PATCH …/settings keeps the check: a warehouse is refused 409 WAREHOUSE_NO_SALES', async () => {
    const m = makeMocks();
    m.tx.business.findUnique.mockResolvedValue({
      settings: {},
      businessKind: 'warehouse',
    });
    await expect(
      m.service.updateSettings(
        'biz-1',
        { display: { publicBoard: true } },
        'u-1',
      ),
    ).rejects.toMatchObject({ response: { code: 'WAREHOUSE_NO_SALES' } });
    expect(m.tx.business.update).not.toHaveBeenCalled();
  });
});
