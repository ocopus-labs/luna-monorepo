import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import type { EmailJobData } from './email.processor';

/**
 * Service for dispatching emails via BullMQ queue.
 * Provides async delivery with automatic retries.
 *
 * Inject this instead of MailService for non-critical emails
 * (invitations, notifications, exports).
 */
@Injectable()
export class EmailQueueService {
  constructor(@InjectQueue('email') private readonly emailQueue: Queue) {}

  async send(data: EmailJobData): Promise<void> {
    await this.emailQueue.add('send-email', data);
  }

  async sendNotification(
    to: string,
    opts: {
      userName?: string;
      title: string;
      message: string;
      subject?: string;
      actionUrl?: string;
      actionText?: string;
      type?: string;
    },
  ): Promise<void> {
    const subject = opts.subject || opts.title;
    const actionHtml = opts.actionUrl
      ? `<p><a href="${opts.actionUrl}">${opts.actionText || 'View'}</a></p>`
      : '';
    await this.emailQueue.add('send-email', {
      to,
      subject,
      html: `<h2>${opts.title}</h2><p>${opts.message.replace(/\n/g, '<br>')}</p>${actionHtml}`,
    });
  }
}
