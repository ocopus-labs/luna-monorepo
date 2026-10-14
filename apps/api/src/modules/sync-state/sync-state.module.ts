import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CapabilitiesModule } from '../capabilities';
import { SyncStateController } from './sync-state.controller';
import { SyncStateService } from './sync-state.service';
import { ChangeFeedController } from './change-feed.controller';
import { ChangeFeedService } from './change-feed.service';
import { ChangeFeedRetentionService } from './change-feed-retention.service';

/**
 * BE-READ-01: per-family versions for the client read layer; OFF-02a: the
 * POS change feed (`GET …/pos/changes`) and its retention sweep.
 */
@Module({
  imports: [PrismaModule, CapabilitiesModule],
  controllers: [SyncStateController, ChangeFeedController],
  providers: [SyncStateService, ChangeFeedService, ChangeFeedRetentionService],
})
export class SyncStateModule {}
