import { Module } from '@nestjs/common';
import { QrController } from './qr.controller';
import { QrService } from './qr.service';
import { PublicQrController } from './public-qr.controller';
import { PrismaModule } from 'src/modules/prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  controllers: [QrController, PublicQrController],
  providers: [QrService],
  exports: [QrService],
})
export class QrModule {}
