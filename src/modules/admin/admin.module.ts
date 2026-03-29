import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { AuditLogService } from 'src/lib/common';

@Module({
  imports: [PrismaModule],
  controllers: [AdminController],
  providers: [AdminService, AuditLogService],
  exports: [AdminService],
})
export class AdminModule {}
