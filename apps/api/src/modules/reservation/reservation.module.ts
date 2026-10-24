import { Module } from '@nestjs/common';
import { ReservationController } from './reservation.controller';
import { ReservationService } from './reservation.service';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
import { AuditLogService } from 'src/lib/common';
import { MCP_TOOL_PROVIDERS } from 'src/lib/packs/mcp-tools.port';
import { BOOKING_TABLE_SYNC_PROVIDER } from 'src/lib/packs/booking-table-sync.port';
import { ReservationMcpTools } from './mcp/reservation.mcp-tools';

@Module({
  imports: [PrismaModule, BusinessModule],
  controllers: [ReservationController],
  providers: [
    ReservationService,
    AuditLogService,
    // BND-3b: the assistant's reservation tools, and the table status sync
    // online booking calls after a guest cancels, both without an import.
    ReservationMcpTools,
    { provide: MCP_TOOL_PROVIDERS, useExisting: ReservationMcpTools },
    { provide: BOOKING_TABLE_SYNC_PROVIDER, useExisting: ReservationService },
  ],
  exports: [ReservationService],
})
export class ReservationModule {}
