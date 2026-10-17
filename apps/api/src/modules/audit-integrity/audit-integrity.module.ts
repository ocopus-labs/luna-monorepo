import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { AuditChainService } from './audit-chain.service';
import { AuditIntegrityController } from './audit-integrity.controller';

/** Audit-log hash chain: sealer cron, hourly anchors, admin verify (PR-6). */
@Module({
  imports: [PrismaModule],
  controllers: [AuditIntegrityController],
  providers: [AuditChainService],
  exports: [AuditChainService],
})
export class AuditIntegrityModule {}
