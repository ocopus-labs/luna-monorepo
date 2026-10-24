import { Module } from '@nestjs/common';
import { KitchenStationController } from './kitchen-station.controller';
import { KitchenStationService } from './kitchen-station.service';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
import { MenuModule } from 'src/modules/menu';
import { AuditLogService } from 'src/lib/common';
import { MCP_TOOL_PROVIDERS } from 'src/lib/packs/mcp-tools.port';
import { KitchenStationMcpTools } from './mcp/kitchen-station.mcp-tools';

@Module({
  imports: [PrismaModule, BusinessModule, MenuModule],
  controllers: [KitchenStationController],
  providers: [
    KitchenStationService,
    AuditLogService,
    // BND-3b: the assistant's kitchen station tools (core MCP finds them).
    KitchenStationMcpTools,
    { provide: MCP_TOOL_PROVIDERS, useExisting: KitchenStationMcpTools },
  ],
  exports: [KitchenStationService],
})
export class KitchenStationModule {}
