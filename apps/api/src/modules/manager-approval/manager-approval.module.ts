import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { AuditLogService } from 'src/lib/common';
import { ManagerApprovalController } from './manager-approval.controller';
import { ManagerApprovalService } from './manager-approval.service';

@Module({
  imports: [PrismaModule],
  controllers: [ManagerApprovalController],
  providers: [ManagerApprovalService, AuditLogService],
  exports: [ManagerApprovalService],
})
export class ManagerApprovalModule {}
