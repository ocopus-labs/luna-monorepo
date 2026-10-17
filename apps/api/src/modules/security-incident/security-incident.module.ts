import { Module } from '@nestjs/common';
import { MailModule } from 'src/modules/mail';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { SecurityIncidentController } from './security-incident.controller';
import { SecurityIncidentService } from './security-incident.service';

/** The breach register and owner-notice tool (compliance PR-6). */
@Module({
  imports: [PrismaModule, MailModule],
  controllers: [SecurityIncidentController],
  providers: [SecurityIncidentService],
  exports: [SecurityIncidentService],
})
export class SecurityIncidentModule {}
