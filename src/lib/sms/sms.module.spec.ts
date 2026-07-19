import { Test } from '@nestjs/testing';
import { SmsModule } from './sms.module';
import { SmsSender } from './sms-sender.interface';
import { ConsoleSmsSender } from './console-sms-sender';

describe('SmsModule', () => {
  const originalEnv = process.env.SMS_SENDER;
  afterEach(() => {
    if (originalEnv === undefined) delete process.env.SMS_SENDER;
    else process.env.SMS_SENDER = originalEnv;
  });

  it('provides ConsoleSmsSender when SMS_SENDER=console', async () => {
    process.env.SMS_SENDER = 'console';
    const moduleRef = await Test.createTestingModule({
      imports: [SmsModule],
    }).compile();
    const sender = moduleRef.get(SmsSender);
    expect(sender).toBeInstanceOf(ConsoleSmsSender);
  });

  it('defaults to ConsoleSmsSender when SMS_SENDER is unset', async () => {
    delete process.env.SMS_SENDER;
    const moduleRef = await Test.createTestingModule({
      imports: [SmsModule],
    }).compile();
    const sender = moduleRef.get(SmsSender);
    expect(sender).toBeInstanceOf(ConsoleSmsSender);
  });
});
