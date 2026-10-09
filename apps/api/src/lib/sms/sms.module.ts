import { Module } from '@nestjs/common';
import { SmsSender } from './sms-sender.interface';
import { ConsoleSmsSender } from './console-sms-sender';
import { resolveSmsSenderName } from './sms-boot-check';

function resolveSmsSenderClass() {
  switch (resolveSmsSenderName()) {
    case 'console':
      // Production refuses to boot on this sender while customer phone OTP is
      // on (assertSmsSenderConfigured in main.ts validateEnv, BE-CUS-10).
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
