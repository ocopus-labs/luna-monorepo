import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { MenuModule } from 'src/modules/menu';
import { OrderModule } from 'src/modules/order';
import { AuditLogService } from 'src/lib/common';
import { AppointmentService } from './appointment.service';
import { AppointmentController } from './appointment.controller';

// `OrderModule` is a plain import, not a `forwardRef`: checkout points one way.
// Orders know nothing about appointments beyond the `appointmentId` a caller
// hands them, which is a Prisma model reference and not a Nest dependency.
@Module({
  imports: [PrismaModule, MenuModule, OrderModule],
  controllers: [AppointmentController],
  providers: [AppointmentService, AuditLogService],
  exports: [AppointmentService],
})
export class AppointmentModule {}
