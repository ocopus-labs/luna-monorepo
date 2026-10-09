import { Logger } from '@nestjs/common';
import { ConsoleSmsSender } from './console-sms-sender';

describe('ConsoleSmsSender', () => {
  const saved = {
    NODE_ENV: process.env.NODE_ENV,
    SMS_CONSOLE_LOG_BODY: process.env.SMS_CONSOLE_LOG_BODY,
  };
  let logSpy: jest.SpyInstance;
  let debugSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    debugSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const output = (spy: jest.SpyInstance) =>
    spy.mock.calls.flat().map(String).join('\n');

  const payload = {
    to: '+919876543210',
    body: 'Your verification code is 482913',
  };

  it('masks the recipient and never logs the body in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SMS_CONSOLE_LOG_BODY = 'true'; // ignored in production
    const result = await new ConsoleSmsSender().send(payload);

    expect(result.messageId).toMatch(/^console-/);
    const out = output(logSpy) + output(debugSpy);
    expect(out).toContain('•••• 3210');
    expect(out).not.toContain('482913');
    expect(out).not.toContain('verification code');
    // No digits beyond the last 4 of the phone number.
    expect(out.replace(/\D/g, '')).toBe('3210');
    expect(debugSpy).not.toHaveBeenCalled();
  });

  it('does not log the body in development by default', async () => {
    process.env.NODE_ENV = 'development';
    delete process.env.SMS_CONSOLE_LOG_BODY;
    await new ConsoleSmsSender().send(payload);
    expect(output(logSpy) + output(debugSpy)).not.toContain('482913');
  });

  it('logs the body at debug level only with SMS_CONSOLE_LOG_BODY=true outside production', async () => {
    process.env.NODE_ENV = 'development';
    process.env.SMS_CONSOLE_LOG_BODY = 'true';
    await new ConsoleSmsSender().send(payload);
    expect(output(logSpy)).not.toContain('482913');
    expect(debugSpy).toHaveBeenCalledWith(expect.stringContaining('482913'));
    expect(output(debugSpy)).not.toContain('98765');
  });
});
