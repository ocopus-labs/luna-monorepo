import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { loadOfflineGrantKeyring } from 'src/lib/auth/offline-grant-keys';
import { OfflineGrantController } from './offline-grant.controller';
import {
  OFFLINE_GRANT_KEYRING,
  OfflineGrantService,
} from './offline-grant.service';
import { OfflineGrantRetentionService } from './offline-grant-retention.service';
import { OfflineSettingsController } from './offline-settings.controller';
import { OfflineSettingsService } from './offline-settings.service';

/**
 * Offline mode, server side (OFF-02b): the signed per-device offline grant,
 * its signing keys, device PIN registration and the owner's offline settings.
 */
@Module({
  imports: [PrismaModule],
  controllers: [OfflineGrantController, OfflineSettingsController],
  providers: [
    {
      provide: OFFLINE_GRANT_KEYRING,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const keyring = loadOfflineGrantKeyring(
          (name) => config.get<string>(name),
          config.get<string>('NODE_ENV') === 'production',
        );
        const log = new Logger('OfflineGrantKeys');
        for (const p of keyring.problems) log.warn(p);
        if (keyring.ephemeral) {
          log.warn(
            'OFFLINE_GRANT_SIGNING_KEY is not set: using a throwaway key for this process (development only). Grants it signs stop verifying after a restart.',
          );
        }
        return keyring;
      },
    },
    OfflineGrantService,
    OfflineSettingsService,
    OfflineGrantRetentionService,
  ],
  // LAN-01: the sync endpoint signs relayed batches' receipts with this key.
  exports: [OfflineGrantService, OfflineSettingsService, OFFLINE_GRANT_KEYRING],
})
export class OfflineModule {}
