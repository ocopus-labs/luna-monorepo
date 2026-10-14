import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CapabilitiesModule } from '../capabilities';
import { SyncStateController } from './sync-state.controller';
import { SyncStateService } from './sync-state.service';

/** BE-READ-01: per-family versions for the client read layer. */
@Module({
  imports: [PrismaModule, CapabilitiesModule],
  controllers: [SyncStateController],
  providers: [SyncStateService],
})
export class SyncStateModule {}
