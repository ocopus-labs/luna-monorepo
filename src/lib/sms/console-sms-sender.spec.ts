import { Logger } from '@nestjs/common';
import { ConsoleSmsSender } from './console-sms-sender';

describe('ConsoleSmsSender', () => {
  it('logs the OTP payload and resolves with a message id', async () => {
    const sender = new ConsoleSmsSender();
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const result = await sender.send({
      to: '+919999912345',
      body: 'Your code is 123456',
    });
    expect(result.messageId).toMatch(/^console-/);
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('+919999912345'),
    );
    logSpy.mockRestore();
  });
});
