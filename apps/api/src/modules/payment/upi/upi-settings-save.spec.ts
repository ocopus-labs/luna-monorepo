import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ConflictException } from '@nestjs/common';
import { UpiService } from './upi.service';
import { UpdateUpiSettingsDto } from 'src/modules/qr/dto/update-upi-settings.dto';

/**
 * `PUT …/qr/settings` (UPI, PRD 16 BE-SET-02). The UPI VPA is where QR
 * prepayments land, so two editors must not silently overwrite each other,
 * and the concurrency fields must never leak into the stored `upi` section.
 */

const makeMocks = (settings: Record<string, unknown> = {}) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    business: {
      findUnique: jest.fn().mockResolvedValue({ settings }),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    business: { findUnique: jest.fn(), update: jest.fn() },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const service = new UpiService(prisma as any);
  return { service, prisma, tx };
};

type Mocks = ReturnType<typeof makeMocks>;

const written = (m: Mocks) => {
  expect(m.tx.business.update).toHaveBeenCalledTimes(1);
  const call = m.tx.business.update.mock.calls[0][0];
  expect(call.where).toEqual({ id: 'r-1' });
  return call.data.settings;
};

describe('UpiService.updateUpiSettings', () => {
  it('writes under the row lock, bumps versions.upi only and returns the version', async () => {
    const m = makeMocks({ currency: 'INR', versions: { upi: 2, tax: 5 } });
    const res = await m.service.updateUpiSettings(
      'r-1',
      { enabled: true, vpa: 'shop@okhdfc' },
      'u-1',
    );
    expect(m.tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT id FROM "businesses" WHERE id = $1 FOR UPDATE',
      'r-1',
    );
    const s = written(m);
    expect(s.versions).toEqual({ upi: 3, tax: 5 });
    expect(s.currency).toBe('INR');
    expect(s.upi).toMatchObject({ enabled: true, vpa: 'shop@okhdfc' });
    expect(m.tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(m.prisma.business.update).not.toHaveBeenCalled();
    expect(res.version).toBe(3);
  });

  it('refuses a stale expectedVersion with 409 SETTINGS_CONFLICT, nothing written', async () => {
    const m = makeMocks({ versions: { upi: 4 } });
    const err = await m.service
      .updateUpiSettings(
        'r-1',
        { vpa: 'shop@okhdfc', expectedVersion: 3 },
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'SETTINGS_CONFLICT',
      details: { section: 'upi', currentVersion: 4 },
    });
    expect(m.tx.business.update).not.toHaveBeenCalled();
    expect(m.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('never stores version or expectedVersion inside upi, nor audits expectedVersion', async () => {
    const m = makeMocks({ versions: { upi: 4 } });
    const res = await m.service.updateUpiSettings(
      'r-1',
      { enabled: false, expectedVersion: 4 },
      'u-1',
    );
    const s = written(m);
    expect(s.upi).not.toHaveProperty('expectedVersion');
    expect(s.upi).not.toHaveProperty('version');
    expect(s.versions.upi).toBe(5);
    expect(
      m.tx.auditLog.create.mock.calls[0][0].data.details.changes,
    ).not.toHaveProperty('expectedVersion');
    expect(res.version).toBe(5);
    expect(res).not.toHaveProperty('expectedVersion');
  });

  it('a round-tripped `version` from GET is stripped by the DTO whitelist before it reaches the service', async () => {
    // The service itself does not strip `version` (loyalty does); the
    // global ValidationPipe({ whitelist: true }) is what keeps it out.
    const dto = plainToInstance(UpdateUpiSettingsDto, {
      enabled: true,
      version: 4,
      expectedVersion: 4,
    });
    expect(await validate(dto, { whitelist: true })).toEqual([]);
    expect(dto).not.toHaveProperty('version');
    expect(dto.expectedVersion).toBe(4);
  });
});
