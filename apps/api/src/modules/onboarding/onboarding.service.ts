import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { UpdateOnboardingStateDto } from './dto';
import {
  EMPTY_ONBOARDING_STATE,
  OnboardingState,
  OnboardingStatus,
} from './interfaces';

@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(private readonly prisma: PrismaService) {}

  async getStatus(businessId: string): Promise<OnboardingStatus> {
    const business = await this.prisma.restaurant.findUnique({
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
    const current = await this.getStatus(businessId);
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

    const updated = await this.prisma.restaurant.update({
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
      isComplete: updated.onboardingCompletedAt !== null,
    };
  }

  /**
   * Businesses the user owns that never finished setup. Backs the dashboard
   * resume banner; served by the partial index added alongside the columns.
   */
  async listIncompleteForOwner(ownerId: string): Promise<
    Array<{
      id: string;
      name: string;
      slug: string;
      type: string;
      state: OnboardingState;
    }>
  > {
    const rows = await this.prisma.restaurant.findMany({
      where: {
        ownerId,
        onboardingCompletedAt: null,
        // Soft-deleted businesses are still rows; nagging the user to finish
        // setting up something they deleted would be worse than saying nothing.
        status: { not: 'deleted' },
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

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      type: r.type,
      state: (r.onboardingState as OnboardingState | null) ?? {},
    }));
  }
}
