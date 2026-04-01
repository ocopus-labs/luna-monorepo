import { Module } from '@nestjs/common';
import { CashDrawerController } from './cash-drawer.controller';
import { CashDrawerService } from './cash-drawer.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { BusinessModule } from 'src/modules/business/business.module';
import { AuditLogService } from 'src/lib/common';

@Module({
  imports: [PrismaModule, BusinessModule],
  controllers: [CashDrawerController],
  providers: [CashDrawerService, AuditLogService],
  exports: [CashDrawerService],
})
export class CashDrawerModule {}
