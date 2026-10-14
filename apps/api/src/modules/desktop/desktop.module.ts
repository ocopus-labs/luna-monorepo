import { Module } from '@nestjs/common';
import { DesktopUpdateController } from './desktop-update.controller';
import { DesktopUpdateService } from './desktop-update.service';

/** The Windows desktop app's server side (TAURI-04): its update feed. */
@Module({
  controllers: [DesktopUpdateController],
  providers: [
    // The service reads process.env; built by hand so tests can pass their own.
    {
      provide: DesktopUpdateService,
      useFactory: () => new DesktopUpdateService(),
    },
  ],
})
export class DesktopModule {}
