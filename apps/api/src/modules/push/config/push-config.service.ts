import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { PushChannel } from '@ocopus/domain';
import { ApnsSender } from '../senders/apns.sender';
import { FcmSender } from '../senders/fcm.sender';
import type { PushSender } from '../senders/push-sender';
import { WebPushSender } from '../senders/web-push.sender';
import {
  configuredChannels,
  readPushConfig,
  type PushConfig,
} from './push.config';

/**
 * The push configuration read once at boot, and one sender per channel.
 * Problems are logged without values; a channel without credentials is off
 * and its sender reports `enabled: false`.
 */
@Injectable()
export class PushConfigService implements OnModuleDestroy {
  private readonly logger = new Logger('PushConfig');
  readonly config: PushConfig;
  private readonly senders: Record<PushChannel, PushSender>;

  constructor() {
    this.config = readPushConfig();
    for (const p of this.config.problems) this.logger.warn(p);
    const on = configuredChannels(this.config);
    this.logger.log(
      `Push: ${this.config.enabled ? 'on' : 'off'} (webpush ${on.webpush ? 'on' : 'off'}, fcm ${on.fcm ? 'on' : 'off'}, apns ${on.apns ? 'on' : 'off'})`,
    );
    this.senders = {
      webpush: new WebPushSender(this.config.vapid),
      fcm: new FcmSender(this.config.fcm),
      apns: new ApnsSender(this.config.apns),
    };
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  channels(): Record<PushChannel, boolean> {
    return configuredChannels(this.config);
  }

  isChannelOn(channel: PushChannel): boolean {
    return this.channels()[channel];
  }

  sender(channel: PushChannel): PushSender {
    return this.senders[channel];
  }

  onModuleDestroy(): void {
    (this.senders.apns as ApnsSender).close();
  }
}
