import { Module } from '@nestjs/common';
import { SmsSender } from './sms-sender.interface';
import { ConsoleSmsSender } from './console-sms-sender';

function resolveSmsSenderClass() {
  const selection = (process.env.SMS_SENDER ?? 'console').toLowerCase();
  switch (selection) {
    case 'console':
      return ConsoleSmsSender;
    // Real providers (msg91, twilio) slot in here behind additional cases.
    default:
      return ConsoleSmsSender;
  }
}

@Module({
  providers: [{ provide: SmsSender, useClass: resolveSmsSenderClass() }],
  exports: [SmsSender],
})
export class SmsModule {}
