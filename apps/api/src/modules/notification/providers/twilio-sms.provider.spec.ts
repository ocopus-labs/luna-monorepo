import { Logger } from '@nestjs/common';
import { TwilioSmsProvider } from './twilio-sms.provider';
import type { NotificationConfigService } from '../config/notification.config';

/**
 * A rejected send: Twilio's error message quotes the number, and it reaches
 * the logs and `notification_logs.error`, so it is scrubbed first.
 */
describe('TwilioSmsProvider error text', () => {
  it('takes the number out of a provider error', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const provider = new TwilioSmsProvider({
      twilioEnabled: false,
    } as unknown as NotificationConfigService);
    const create = jest
      .fn()
      .mockRejectedValue(
        new Error("The 'To' number +919876543210 is not a valid phone number."),
      );
    (provider as unknown as { client: unknown }).client = {
      messages: { create },
    };
    const res = await provider.send({ to: '+919876543210', body: 'hi' });
    expect(res.success).toBe(false);
    expect(res.error).toContain('[number]');
    expect(res.error).not.toContain('9876543210');
    expect(JSON.stringify(error.mock.calls)).not.toContain('9876543210');
    jest.restoreAllMocks();
  });
});
