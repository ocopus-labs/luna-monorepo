import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { INVOICED_PAYMENT_STATUSES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { countCatalog } from 'src/modules/catalog';
import { UpdateOnboardingStateDto } from './dto';
import {
  EMPTY_ONBOARDING_STATE,
  OnboardingCatalogCount,
  OnboardingState,
  OnboardingStatus,
} from './interfaces';

@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * QA DSH-3: a business that has sold something is live, whatever the wizard
   * recorded (an outlet seeded or created outside the wizard, or an owner who
   * skipped setup and started selling). It is treated as onboarded: no
   * dashboard setup panel, no "Continue setup" on the account page, and the
   * wizard sends it to its dashboard. `completedAt` stays the honest column
   * value (null until someone launches), so the stamp is never invented.
   */
  private async hasSales(businessId: string): Promise<boolean> {
    const sale = await this.prisma.order.findFirst({
      where: {
        businessId,
        paymentStatus: { in: [...INVOICED_PAYMENT_STATUSES] },
      },
      select: { id: true },
    });
    return sale !== null;
  }

  /**
   * CQ-13: the catalog the business can sell, from the rows. The wizard's
   * catalog step is done (and summarised) from this, so a resumed wizard
   * knows about items added in an earlier visit or outside the wizard.
   */
  private catalogCount(businessId: string): Promise<OnboardingCatalogCount> {
    return countCatalog(this.prisma, businessId);
  }

  async getStatus(businessId: string): Promise<OnboardingStatus> {
    const [status, catalog] = await Promise.all([
      this.readStatus(businessId),
      this.catalogCount(businessId),
    ]);
    const live = status.isComplete || (await this.hasSales(businessId));
    return { ...status, isComplete: live, catalog };
  }

  /** The stored state and completion column, nothing derived. */
  private async readStatus(
    businessId: string,
  ): Promise<Omit<OnboardingStatus, 'catalog'>> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { onboardingState: true, onboardingCompletedAt: true },
    });

    if (!business) {
      throw new NotFoundException('Business not found');
    }

    return {
      state: (business.onboardingState as OnboardingState | null) ?? {
        ...EMPTY_ONBOARDING_STATE,
      },
      completedAt: business.onboardingCompletedAt,
      isComplete: business.onboardingCompletedAt !== null,
    };
  }

  /**
   * Merges a partial update into the saved state.
   *
   * MERGE, never replace. The wizard saves from several places (step change,
   * a step's own action, the launch button) and each knows only about its own
   * slice. A replacing write would let a step-change save clobber the
   * summaries a step action had just recorded.
   *
   * `completed` and `summaries` are themselves merged key-by-key for the same
   * reason: the payment step reporting its own completion must not erase the
   * menu step's.
   */
  async updateState(
    businessId: string,
    dto: UpdateOnboardingStateDto,
    userId: string,
  ): Promise<OnboardingStatus> {
    const current = await this.readStatus(businessId);
    const { complete, ...incoming } = dto;

    const merged: OnboardingState = {
      ...current.state,
      ...incoming,
      completed: { ...current.state.completed, ...incoming.completed },
      summaries: { ...current.state.summaries, ...incoming.summaries },
    };

    // Completion is one-way. Re-running the wizard on an already-live business
    // (to change its menu, say) must not reopen the resume banner, and the
    // original timestamp is the honest record of when setup finished.
    const shouldComplete = complete === true && !current.isComplete;

    const updated = await this.prisma.business.update({
      where: { id: businessId },
      data: {
        onboardingState: merged as Prisma.InputJsonValue,
        ...(shouldComplete ? { onboardingCompletedAt: new Date() } : {}),
      },
      select: { onboardingState: true, onboardingCompletedAt: true },
    });

    if (shouldComplete) {
      this.logger.log(
        `Onboarding completed for business ${businessId} by user ${userId}`,
      );
    }

    return {
      state: (updated.onboardingState as OnboardingState | null) ?? {},
      completedAt: updated.onboardingCompletedAt,
      isComplete:
        updated.onboardingCompletedAt !== null ||
        (await this.hasSales(businessId)),
      catalog: await this.catalogCount(businessId),
    };
  }

  /**
   * Businesses the user owns that never finished setup and have never sold
   * anything (QA DSH-3: a live business is onboarded, see `hasSales`). Backs
   * the dashboard resume banner; served by the partial index added alongside
   * the columns.
   */
  async listIncompleteForOwner(ownerId: string): Promise<
    Array<{
      id: string;
      name: string;
      slug: string;
      type: string;
      state: OnboardingState;
      catalog: OnboardingCatalogCount;
    }>
  > {
    const rows = await this.prisma.business.findMany({
      where: {
        ownerId,
        onboardingCompletedAt: null,
        // Soft-deleted businesses are still rows; nagging the user to finish
        // setting up something they deleted would be worse than saying nothing.
        status: { not: 'deleted' },
        orders: {
          none: { paymentStatus: { in: [...INVOICED_PAYMENT_STATUSES] } },
        },
      },
      select: {
        id: true,
        name: true,
        slug: true,
        type: true,
        onboardingState: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    // An owner has a handful of unfinished setups; one count each.
    return Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        name: r.name,
        slug: r.slug,
        type: r.type,
        state: (r.onboardingState as OnboardingState | null) ?? {},
        catalog: await this.catalogCount(r.id),
      })),
    );
  }
}
