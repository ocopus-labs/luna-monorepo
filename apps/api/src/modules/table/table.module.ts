import { Module } from '@nestjs/common';
import { TableController } from './table.controller';
import { TableService } from './table.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { AuditLogService } from 'src/lib/common';
import { ORDER_LIFECYCLE_HOOKS } from 'src/lib/orders/order-lifecycle';
import { TABLE_STATS_READER } from 'src/lib/packs/table-stats.port';
import { TableOrderLifecycle } from './table-order.lifecycle';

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
  ],
  exports: [TableService],
})
export class TableModule {}
