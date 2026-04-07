import { Module } from '@nestjs/common';
import { TeamController } from './team.controller';
import { TeamService } from './team.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { SubscriptionModule } from '../subscription/subscription.module';
import { QueuesModule } from 'src/lib/queues';
import { AuditLogService } from 'src/lib/common';

@Module({
  imports: [PrismaModule, BusinessModule, SubscriptionModule, QueuesModule],
  controllers: [TeamController],
  providers: [TeamService, AuditLogService],
  exports: [TeamService],
})
export class TeamModule {}
