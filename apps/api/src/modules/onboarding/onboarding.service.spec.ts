import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isCatalogScoped } from 'src/modules/catalog';
import { OnboardingService } from './onboarding.service';

/**
 * `onboardingState` is written from several independent places -- a step
 * change, a step's own action button, the launch button -- each knowing only
 * about its own slice. These tests pin the merge semantics that make that
 * safe, and the one-way nature of completion.
 */
describe('OnboardingService', () => {
  const EXISTING_STATE = {
    currentStepId: 'menu',
    furthestStepId: 'menu',
    completed: { menu: true },
    summaries: { menu: 'Created 24 items across 6 categories' },
    selectedFeatures: ['inventory'],
  };

  let service: OnboardingService;
  let prisma: {
    business: {
      findUnique: jest.Mock;
      findMany: jest.Mock;
      update: jest.Mock;
    };
    order: { findFirst: jest.Mock };
    $queryRaw: jest.Mock;
  };

  beforeEach(() => {
    prisma = {
      business: {
        findUnique: jest.fn().mockResolvedValue({
          onboardingState: EXISTING_STATE,
          onboardingCompletedAt: null,
        }),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            onboardingState: data.onboardingState,
            onboardingCompletedAt: data.onboardingCompletedAt ?? null,
          }),
        ),
      },
      // No sales unless a test says otherwise.
      order: { findFirst: jest.fn().mockResolvedValue(null) },
      // CQ-13: the catalog count (`countCatalog`); empty unless a test says so.
      $queryRaw: jest.fn().mockResolvedValue([{ n: 0, c: 0 }]),
    };
    service = new OnboardingService(prisma as never);
  });

  function stateWrittenToDb(): Record<string, unknown> {
    expect(prisma.business.update).toHaveBeenCalledTimes(1);
    return prisma.business.update.mock.calls[0][0].data
      .onboardingState as Record<string, unknown>;
  }

  describe('getStatus', () => {
    it('throws when the business does not exist', async () => {
      prisma.business.findUnique.mockResolvedValue(null);
      await expect(service.getStatus('nope')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns an empty state rather than null for a fresh business', async () => {
      prisma.business.findUnique.mockResolvedValue({
        onboardingState: null,
        onboardingCompletedAt: null,
      });

      const status = await service.getStatus('biz-1');

      expect(status.state).toEqual({});
      expect(status.isComplete).toBe(false);
    });

    it('reports completion from the timestamp', async () => {
      const when = new Date('2026-07-01T10:00:00Z');
      prisma.business.findUnique.mockResolvedValue({
        onboardingState: {},
        onboardingCompletedAt: when,
      });

      const status = await service.getStatus('biz-1');

      expect(status.isComplete).toBe(true);
      expect(status.completedAt).toBe(when);
    });

    it('treats a business that has sold something as onboarded (QA DSH-3)', async () => {
      prisma.order.findFirst.mockResolvedValue({ id: 'o-1' });

      const status = await service.getStatus('biz-1');

      expect(status.isComplete).toBe(true);
      // The column is not invented: nobody launched the wizard.
      expect(status.completedAt).toBeNull();
      expect(prisma.order.findFirst).toHaveBeenCalledWith({
        where: {
          businessId: 'biz-1',
          paymentStatus: { in: ['paid', 'partially_refunded', 'refunded'] },
        },
        select: { id: true },
      });
    });

    it('counts the catalog from the rows, not the stored state (CQ-13)', async () => {
      // A resumed wizard: an earlier visit added 12 items, this state says nothing.
      prisma.$queryRaw.mockResolvedValue([{ n: 12, c: 3 }]);

      const status = await service.getStatus('biz-1');

      expect(status.catalog).toEqual({ items: 12, categories: 3 });
      const sql = prisma.$queryRaw.mock.calls[0][0] as Prisma.Sql;
      expect(isCatalogScoped(sql, 'biz-1')).toBe(true);
    });

    it('stays incomplete with no sales, and skips the sales read once launched', async () => {
      expect((await service.getStatus('biz-1')).isComplete).toBe(false);

      prisma.order.findFirst.mockClear();
      prisma.business.findUnique.mockResolvedValue({
        onboardingState: {},
        onboardingCompletedAt: new Date('2026-07-01T10:00:00Z'),
      });
      await service.getStatus('biz-1');
      expect(prisma.order.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('updateState', () => {
    it('answers with the catalog count, so the step sees items it just added (CQ-13)', async () => {
      prisma.$queryRaw.mockResolvedValue([{ n: 3, c: 1 }]);
      const status = await service.updateState(
        'biz-1',
        { currentStepId: 'payment' },
        'user-1',
      );
      expect(status.catalog).toEqual({ items: 3, categories: 1 });
    });

    it('merges rather than replaces, preserving untouched keys', async () => {
      await service.updateState(
        'biz-1',
        { currentStepId: 'payment' },
        'user-1',
      );

      const written = stateWrittenToDb();
      expect(written.currentStepId).toBe('payment');
      expect(written.furthestStepId).toBe('menu');
      expect(written.selectedFeatures).toEqual(['inventory']);
    });

    it('merges completed flags key-by-key instead of overwriting the map', async () => {
      await service.updateState(
        'biz-1',
        { completed: { payment: true } },
        'user-1',
      );

      // The menu step's completion must survive the payment step reporting its own.
      expect(stateWrittenToDb().completed).toEqual({
        menu: true,
        payment: true,
      });
    });

    it('merges summaries key-by-key', async () => {
      await service.updateState(
        'biz-1',
        { summaries: { payment: '2 payment methods, GST at 5%' } },
        'user-1',
      );

      expect(stateWrittenToDb().summaries).toEqual({
        menu: 'Created 24 items across 6 categories',
        payment: '2 payment methods, GST at 5%',
      });
    });

    it('does not persist the `complete` flag itself into the state blob', async () => {
      await service.updateState('biz-1', { complete: true }, 'user-1');

      expect(stateWrittenToDb()).not.toHaveProperty('complete');
    });

    it('stamps the completion timestamp when complete is true', async () => {
      const status = await service.updateState(
        'biz-1',
        { complete: true },
        'user-1',
      );

      const data = prisma.business.update.mock.calls[0][0].data;
      expect(data.onboardingCompletedAt).toBeInstanceOf(Date);
      expect(status.isComplete).toBe(true);
    });

    it('leaves the timestamp alone when complete is not set', async () => {
      await service.updateState('biz-1', { currentStepId: 'tables' }, 'user-1');

      expect(prisma.business.update.mock.calls[0][0].data).not.toHaveProperty(
        'onboardingCompletedAt',
      );
    });

    it('never re-stamps an already-completed business', async () => {
      const original = new Date('2026-01-01T00:00:00Z');
      prisma.business.findUnique.mockResolvedValue({
        onboardingState: EXISTING_STATE,
        onboardingCompletedAt: original,
      });

      await service.updateState('biz-1', { complete: true }, 'user-1');

      // Re-running the wizard on a live business must not move the timestamp.
      expect(prisma.business.update.mock.calls[0][0].data).not.toHaveProperty(
        'onboardingCompletedAt',
      );
    });

    it('still stamps the timestamp on Launch for a business that already sells', async () => {
      prisma.order.findFirst.mockResolvedValue({ id: 'o-1' });

      await service.updateState('biz-1', { complete: true }, 'user-1');

      const data = prisma.business.update.mock.calls[0][0].data;
      expect(data.onboardingCompletedAt).toBeInstanceOf(Date);
    });

    it('reports a selling business as complete after a step save', async () => {
      prisma.order.findFirst.mockResolvedValue({ id: 'o-1' });

      const status = await service.updateState(
        'biz-1',
        { currentStepId: 'tables' },
        'user-1',
      );

      expect(status.isComplete).toBe(true);
      expect(status.completedAt).toBeNull();
    });
  });

  describe('listIncompleteForOwner', () => {
    it('scopes to the owner and excludes deleted businesses', async () => {
      await service.listIncompleteForOwner('user-1');

      expect(prisma.business.findMany.mock.calls[0][0].where).toEqual({
        ownerId: 'user-1',
        onboardingCompletedAt: null,
        status: { not: 'deleted' },
        // QA DSH-3: a business that has sold is live, not "setup in progress".
        orders: {
          none: {
            paymentStatus: { in: ['paid', 'partially_refunded', 'refunded'] },
          },
        },
      });
    });

    it('defaults a null state blob to an empty object', async () => {
      prisma.business.findMany.mockResolvedValue([
        {
          id: 'biz-1',
          name: 'Acme',
          slug: 'acme',
          type: 'restaurant',
          onboardingState: null,
        },
      ]);

      const [row] = await service.listIncompleteForOwner('user-1');

      expect(row.state).toEqual({});
      expect(row.catalog).toEqual({ items: 0, categories: 0 });
    });
  });
});
