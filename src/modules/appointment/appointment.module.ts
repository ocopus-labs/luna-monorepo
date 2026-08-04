import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { MenuModule } from 'src/modules/menu';
import { AuditLogService } from 'src/lib/common';
import { AppointmentService } from './appointment.service';
import { AppointmentController } from './appointment.controller';

@Module({
  imports: [PrismaModule, MenuModule],
  controllers: [AppointmentController],
  providers: [AppointmentService, AuditLogService],
  exports: [AppointmentService],
})
export class AppointmentModule {}
