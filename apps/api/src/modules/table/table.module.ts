import { Module } from '@nestjs/common';
import { TableController } from './table.controller';
import { TableService } from './table.service';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
import { AuditLogService } from 'src/lib/common';
import { ORDER_LIFECYCLE_HOOKS } from 'src/lib/orders/order-lifecycle';
import { TABLE_STATS_READER } from 'src/lib/packs/table-stats.port';
import { TableOrderLifecycle } from './table-order.lifecycle';
import { MCP_TOOL_PROVIDERS } from 'src/lib/packs/mcp-tools.port';
import { TableMcpTools } from './mcp/table.mcp-tools';

@Module({
  imports: [PrismaModule, BusinessModule],
  controllers: [TableController],
  providers: [
    TableService,
    AuditLogService,
    // ORD-2: what an order does to its table (order lifecycle hooks), and
    // the table figures analytics reads, both registered for the core to
    // find without importing this module.
    TableOrderLifecycle,
    { provide: ORDER_LIFECYCLE_HOOKS, useExisting: TableOrderLifecycle },
    { provide: TABLE_STATS_READER, useExisting: TableService },
    // BND-3b: the assistant's table tools, found by the core MCP module.
    TableMcpTools,
    { provide: MCP_TOOL_PROVIDERS, useExisting: TableMcpTools },
  ],
  exports: [TableService],
})
export class TableModule {}
