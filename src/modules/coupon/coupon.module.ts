import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { CouponService } from './coupon.service';
import { CouponController } from './coupon.controller';
import { CouponOrderListener } from './coupon-order.listener';

@Module({
  imports: [PrismaModule],
  controllers: [CouponController],
  providers: [CouponService, CouponOrderListener],
  exports: [CouponService],
})
export class CouponModule {}
