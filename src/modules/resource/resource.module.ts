import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { AuditLogService } from 'src/lib/common';
import { ResourceService } from './resource.service';
import { ResourceController } from './resource.controller';

@Module({
  imports: [PrismaModule],
  controllers: [ResourceController],
  providers: [ResourceService, AuditLogService],
  exports: [ResourceService],
})
export class ResourceModule {}
