import { Module } from '@nestjs/common';
import {
  OnboardingController,
  OnboardingSummaryController,
} from './onboarding.controller';
import { OnboardingService } from './onboarding.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  controllers: [OnboardingController, OnboardingSummaryController],
  providers: [OnboardingService],
  exports: [OnboardingService],
})
export class OnboardingModule {}
