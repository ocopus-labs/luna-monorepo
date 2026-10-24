import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { UpiService } from './upi.service';

/**
 * UPI settings and the UPI payment QR (BND-3b). Its own small module so guest
 * checkout and the table QR screens can import it without the whole
 * `PaymentModule`.
 */
@Module({
  imports: [PrismaModule],
  providers: [UpiService],
  exports: [UpiService],
})
export class UpiModule {}
