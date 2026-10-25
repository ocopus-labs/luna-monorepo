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
import { BusinessService } from './business.service';
import { UpdateBusinessSettingsDto } from './dto/business-settings.dto';

/**
 * RX-14: the price-tag legal-metrology lines (`settings.labels`) through
 * `PATCH /business/:businessId/settings`: merged key by key (a save of one
 * field keeps the others), `null` clears a field, the size chart is replaced
 * whole and checked (400 LABEL_SIZE_CHART_INVALID, nothing written), and the
 * save bumps only the `labels` section version.
 */
const makeMocks = (settings: Record<string, unknown> = {}) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    business: {
      findUnique: jest.fn().mockResolvedValue({ settings }),
      update: jest.fn(({ data }: any) =>
        Promise.resolve({ id: 'biz-1', slug: 'acme', ...data }),
      ),
    },
  };
  const prisma = {
    business: { findUnique: jest.fn(), update: jest.fn() },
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
  return { service, tx };
};

const written = (tx: { business: { update: jest.Mock } }) =>
  tx.business.update.mock.calls[0][0].data.settings as Record<string, any>;

describe('label settings (RX-14)', () => {
  it('merges key by key, clears with null and bumps only the labels version', async () => {
    const { service, tx } = makeMocks({
      labels: {
        makerName: 'Trendz Retail',
        careEmail: 'care@trendz.in',
        sizeChart: { M: 'Chest 102 cm', L: 'Chest 107 cm' },
      },
      versions: { labels: 2, privacy: 5 },
    });
    await service.updateSettings(
      'biz-1',
      {
        labels: {
          careEmail: null,
          printMaker: false,
          sizeChart: { S: 'Chest 97 cm' },
        },
        expectedVersions: { labels: 2 },
      },
      'u-1',
    );
    const s = written(tx);
    expect(s.labels).toEqual({
      makerName: 'Trendz Retail',
      careEmail: null,
      printMaker: false,
      sizeChart: { S: 'Chest 97 cm' },
    });
    expect(s.versions).toMatchObject({ labels: 3, privacy: 5 });
  });

  it.each([
    ['an array', ['M']],
    ['a blank measurement', { M: ' ' }],
    ['a number', { M: 102 }],
    ['a long measurement', { M: 'x'.repeat(41) }],
    ['a reserved key', JSON.parse('{"__proto__": "x"}')],
    [
      'too many sizes',
      Object.fromEntries(Array.from({ length: 61 }, (_, i) => [`S${i}`, 'x'])),
    ],
  ])(
    'refuses %s in the size chart and writes nothing',
    async (_n, sizeChart) => {
      const { service, tx } = makeMocks();
      const err = await service
        .updateSettings(
          'biz-1',
          { labels: { sizeChart: sizeChart as any } },
          'u-1',
        )
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({
        code: 'LABEL_SIZE_CHART_INVALID',
      });
      expect(tx.business.update).not.toHaveBeenCalled();
    },
  );

  it('the DTO validates each field', async () => {
    const ok = plainToInstance(UpdateBusinessSettingsDto, {
      labels: {
        makerRole: 'importer',
        makerName: null,
        careEmail: 'care@trendz.in',
        carePhone: '+91 20 4000 1000',
        countryOfOrigin: 'Bangladesh',
        packaged: true,
        netQuantity: '1 N',
        showPrice: true,
        sizeChart: { M: 'Chest 102 cm' },
      },
      expectedVersions: { labels: 0 },
    });
    expect(await validate(ok)).toHaveLength(0);
    for (const bad of [
      { makerRole: 'wizard' },
      { careEmail: 'nope' },
      { carePhone: 'call us' },
      { makerAddress: 'x'.repeat(161) },
      { printMaker: 'yes' },
      { sizeChart: 'M' },
    ]) {
      const dto = plainToInstance(UpdateBusinessSettingsDto, { labels: bad });
      expect((await validate(dto)).length).toBeGreaterThan(0);
    }
  });
});
