const sendMock = jest.fn();
jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({ emails: { send: sendMock } })),
}));

import { MailQuotaPausedError, MailService } from './mail.service';
import type { MailConfigService } from './mail-config.service';

function build(
  overrides: Partial<Record<keyof MailConfigService, unknown>> = {},
) {
  const config = {
    apiKey: 're_test',
    from: 'noreply@example.com',
    appUrl: 'http://localhost:5173',
    deliveryEnabled: true,
    isProduction: false,
    ...overrides,
  } as unknown as MailConfigService;
  const service = new MailService(config);
  service.onModuleInit();
  return service;
}

const mail = { to: 'owner@example.com', subject: 'Hi', text: 'code 123456' };

describe('MailService delivery controls', () => {
  beforeEach(() => {
    sendMock.mockReset();
    jest.useRealTimers();
  });

  it('MAIL_DELIVERY=off never calls Resend and reports success', async () => {
    const service = build({ deliveryEnabled: false });
    const res = await service.send(mail);
    expect(sendMock).not.toHaveBeenCalled();
    expect(res.success).toBe(true);
  });

  it('MAIL_DELIVERY=off works even with no RESEND_API_KEY', async () => {
    const service = build({ deliveryEnabled: false, apiKey: '' });
    await expect(service.send(mail)).resolves.toMatchObject({ success: true });
  });

  it('sends normally when delivery is on', async () => {
    sendMock.mockResolvedValue({ data: { id: 'em_1' }, error: null });
    const res = await build().send(mail);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(res.id).toBe('em_1');
  });

  it('pauses sending until the next UTC day after daily_quota_exceeded', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-09T15:00:00Z'));
    sendMock.mockResolvedValue({
      data: null,
      error: {
        name: 'daily_quota_exceeded',
        message: 'quota',
        statusCode: 429,
      },
    });
    const service = build();
    await expect(service.send(mail)).rejects.toThrow('quota');
    await expect(service.send(mail)).rejects.toThrow(
      'sending paused until 2026-10-10T00:00:00.000Z',
    );
    expect(sendMock).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date('2026-10-10T00:00:01Z'));
    sendMock.mockResolvedValue({ data: { id: 'em_2' }, error: null });
    await expect(service.send(mail)).resolves.toMatchObject({ id: 'em_2' });
  });

  it('pauses until the 1st of next month after monthly_quota_exceeded', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-09T15:00:00Z'));
    sendMock.mockResolvedValue({
      data: null,
      error: {
        name: 'monthly_quota_exceeded',
        message: 'quota',
        statusCode: 429,
      },
    });
    const service = build();
    await expect(service.send(mail)).rejects.toThrow();
    await expect(service.send(mail)).rejects.toThrow(
      '2026-11-01T00:00:00.000Z',
    );
  });

  it('throws a typed MailQuotaPausedError so queued senders defer, not fail', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-09T15:00:00Z'));
    sendMock.mockResolvedValue({
      data: null,
      error: {
        name: 'daily_quota_exceeded',
        message: 'quota',
        statusCode: 429,
      },
    });
    const service = build();
    const first = await service.send(mail).catch((e: unknown) => e);
    expect(first).toBeInstanceOf(MailQuotaPausedError);
    expect((first as MailQuotaPausedError).until.toISOString()).toBe(
      '2026-10-10T00:00:00.000Z',
    );
    const second = await service.send(mail).catch((e: unknown) => e);
    expect(second).toBeInstanceOf(MailQuotaPausedError);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('passes the idempotency key and from name to Resend', async () => {
    sendMock.mockResolvedValue({ data: { id: 'em_9' }, error: null });
    await build().send({
      ...mail,
      idempotencyKey: 'rcpt-1',
      fromName: 'Cafe "Uno"',
    });
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: expect.stringMatching(/^"Cafe Uno" <.+>$/),
      }),
      { idempotencyKey: 'rcpt-1' },
    );
  });

  it('does not pause on a transient rate limit', async () => {
    sendMock.mockResolvedValueOnce({
      data: null,
      error: {
        name: 'rate_limit_exceeded',
        message: 'slow down',
        statusCode: 429,
      },
    });
    sendMock.mockResolvedValueOnce({ data: { id: 'em_3' }, error: null });
    const service = build();
    await expect(service.send(mail)).rejects.toThrow('slow down');
    await expect(service.send(mail)).resolves.toMatchObject({ id: 'em_3' });
  });
});
