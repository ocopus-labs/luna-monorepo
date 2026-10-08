import { Module } from '@nestjs/common';
import { TeamController } from './team.controller';
import { InvitationController } from './invitation.controller';
import { TeamService } from './team.service';
import { TeamInvitationService } from './team-invitation.service';
import { TeamClockService } from './team-clock.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { SubscriptionModule } from '../subscription/subscription.module';
import { QueuesModule } from 'src/lib/queues';
import { AuditLogService } from 'src/lib/common';

@Module({
  imports: [PrismaModule, BusinessModule, SubscriptionModule, QueuesModule],
  controllers: [TeamController, InvitationController],
  providers: [
    TeamService,
    TeamInvitationService,
    TeamClockService,
    AuditLogService,
  ],
  exports: [TeamService, TeamClockService],
})
export class TeamModule {}
