/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unnecessary-type-assertion -- jest mocks and fake-db rows are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { ConflictException } from '@nestjs/common';
import { AggregatorSettingsService } from './aggregator-settings.service';

/** Settings › Online apps (AG-04): saved under the row lock, versioned, audited. */

function setup(settings: Record<string, unknown> = {}) {
  const state = { settings: { ...settings } as Record<string, unknown> };
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    restaurant: {
      findUnique: jest.fn(() => Promise.resolve({ settings: state.settings })),
      update: jest.fn(
        ({ data }: { data: { settings: Record<string, unknown> } }) => {
          state.settings = data.settings;
          return Promise.resolve({});
        },
      ),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  return {
    service: new AggregatorSettingsService(prisma as never),
    tx,
    state,
  };
}

const manager = { userId: 'u-1', role: 'manager' };

describe('AggregatorSettingsService', () => {
  it('reads the defaults: Swiggy and Zomato on, Other off, version 0', async () => {
    const { service } = setup();
    const res = await service.get('r-1', 'staff');
    expect(res.channels.map((c) => [c.channel, c.enabled])).toEqual([
      ['swiggy', true],
      ['zomato', true],
      ['other', false],
    ]);
    expect(res).toMatchObject({ version: 0, canEdit: false });
    expect(res.channels.every((c) => c.operatorPaysGst)).toBe(true);
  });

  it('saves a channel, upper-cases the GSTIN, bumps the version and audits the change', async () => {
    const { service, tx, state } = setup({ versions: { tax: 3 } });
    const res = await service.update(
      'r-1',
      {
        expectedVersion: 0,
        channels: [
          {
            channel: 'swiggy',
            enabled: true,
            operatorGstin: '29aabcb1234c1z5',
            commissionPct: 22.5,
          },
          { channel: 'other', enabled: true },
        ],
      },
      manager,
    );
    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE'),
      'r-1',
    );
    expect(res.version).toBe(1);
    expect(res.canEdit).toBe(true);
    expect(res.channels[0]).toMatchObject({
      operatorGstin: '29AABCB1234C1Z5',
      commissionPct: 22.5,
    });
    expect(res.channels[2]).toMatchObject({ channel: 'other', enabled: true });
    // Other sections keep their versions.
    expect(state.settings.versions).toEqual({ tax: 3, aggregators: 1 });
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          restaurantId: 'r-1',
          action: 'aggregators.settings_updated',
          details: {
            changes: {
              'swiggy.operatorGstin': { from: null, to: '29AABCB1234C1Z5' },
              'swiggy.commissionPct': { from: null, to: 22.5 },
              'other.enabled': { from: false, to: true },
            },
          },
        }),
      }),
    );
  });

  it('a stale version is a 409 SETTINGS_CONFLICT and writes nothing', async () => {
    const { service, tx } = setup({ versions: { aggregators: 2 } });
    const err = await service
      .update('r-1', { expectedVersion: 1, channels: [] }, manager)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(tx.restaurant.update).not.toHaveBeenCalled();
  });

  it('roles that do not read revenue never see the commission %', async () => {
    const { service } = setup({
      aggregators: {
        channels: [{ channel: 'swiggy', enabled: true, commissionPct: 25 }],
      },
    });
    expect(
      (await service.get('r-1', 'staff')).channels[0].commissionPct,
    ).toBeNull();
    expect(
      (await service.get('r-1', 'accountant')).channels[0].commissionPct,
    ).toBe(25);
    expect(
      (await service.get('r-1', 'manager')).channels[0].commissionPct,
    ).toBe(25);
  });
});
