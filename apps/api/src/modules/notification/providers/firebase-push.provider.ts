// apps/api/src/modules/notification/providers/firebase-push.provider.ts
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  NotificationProvider,
  PushPayload,
  SendResult,
} from './notification-provider.interface';
import { NotificationConfigService } from '../config/notification.config';
// firebase-admin 14 removed the namespaced `admin.*` API; use the modular
// entry points.
import { App, cert, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

@Injectable()
export class FirebasePushProvider
  implements NotificationProvider, OnModuleInit
{
  private readonly logger = new Logger(FirebasePushProvider.name);
  readonly type = 'push' as const;
  private app: App | null = null;

  constructor(private readonly config: NotificationConfigService) {}

  onModuleInit() {
    if (this.config.firebaseProjectId) {
      this.app = initializeApp({
        credential: cert({
          projectId: this.config.firebaseProjectId,
          privateKey: this.config.firebasePrivateKey?.replace(/\\n/g, '\n'),
          clientEmail: this.config.firebaseClientEmail,
        }),
      });
      this.logger.log('Firebase Admin initialized');
    } else {
      this.logger.warn('Firebase not configured — push notifications disabled');
    }
  }

  async send(payload: PushPayload): Promise<SendResult> {
    if (!this.app) {
      return { success: false, error: 'Firebase not configured' };
    }
    try {
      const messageId = await getMessaging(this.app).send({
        token: payload.token,
        notification: {
          title: payload.title,
          body: payload.body,
          imageUrl: payload.imageUrl,
        },
        data: payload.data,
      });
      this.logger.log(`Push sent: ${messageId}`);
      return { success: true, providerMessageId: messageId };
    } catch (error) {
      this.logger.error(`Push failed: ${error.message}`);
      return { success: false, error: error.message };
    }
  }
}
