import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { DeviceController } from './device.controller';
import {
  AccountDeviceController,
  DevicePublicController,
} from './device-public.controller';
import { DeviceService } from './device.service';

/** Registered devices and pairing (TAURI-03). */
@Module({
  imports: [PrismaModule],
  controllers: [
    DeviceController,
    DevicePublicController,
    AccountDeviceController,
  ],
  providers: [DeviceService],
  exports: [DeviceService],
})
export class DeviceModule {}
