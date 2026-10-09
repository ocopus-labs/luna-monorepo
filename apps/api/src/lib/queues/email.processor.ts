import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { MailService } from 'src/modules/mail/mail.service';
import { maskEmail } from 'src/lib/common/utils/pii-mask';

export interface EmailJobData {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

@Processor('email')
export class EmailProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailProcessor.name);

  constructor(private readonly mailService: MailService) {
    super();
  }

  async process(job: Job<EmailJobData>): Promise<void> {
    const { to, subject, html, text } = job.data;
    // Never the address itself: invitations reach people who never sign up.
    this.logger.log(
      `Processing email job ${job.id}: ${subject} → ${maskEmail(to)}`,
    );

    await this.mailService.send({ to, subject, html, text });

    this.logger.log(`Email sent: ${job.id}`);
  }
}
