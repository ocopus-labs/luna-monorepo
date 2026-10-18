import { Module } from '@nestjs/common';
import { UploadModule } from 'src/lib/common/upload';
import { MediaModule } from 'src/modules/media';
import { PrismaModule } from '../prisma/prisma.module';
import { StorefrontSettingsController } from './storefront.controller';
import { StorefrontService } from './storefront.service';

/**
 * Guest page customization (guest-customization-plan, GC1): Settings › Guest
 * pages and the public `storefront` slice (`src/lib/storefront`, pure
 * functions the customer-order and privacy reads call on the row they
 * already selected).
 */
@Module({
  imports: [PrismaModule, UploadModule, MediaModule],
  controllers: [StorefrontSettingsController],
  providers: [StorefrontService],
  exports: [StorefrontService],
})
export class StorefrontModule {}
