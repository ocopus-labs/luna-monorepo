import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { CustomerAuthModule } from 'src/modules/customer-auth';
import { ReviewService } from './review.service';
import { ReviewController } from './review.controller';

@Module({
  imports: [PrismaModule, CustomerAuthModule],
  controllers: [ReviewController],
  providers: [ReviewService],
  exports: [ReviewService],
})
export class ReviewModule {}
