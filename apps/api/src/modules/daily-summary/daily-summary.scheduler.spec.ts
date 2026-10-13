jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/mail/mail.service', () => ({
  MailService: class MailService {},
}));
jest.mock('src/modules/payment/payment.service', () => ({
  PaymentService: class PaymentService {},
}));

import { DailySummaryScheduler } from './daily-summary.scheduler';

/** Retention: members who left (30 days) and WhatsApp webhook events (90 days). */
describe('DailySummaryScheduler.sweep', () => {
  it('deletes recipients of members removed over 30 days ago and webhook events over 90 days', async () => {
    const sql: string[] = [];
    const prisma = {
      $executeRaw: jest.fn((q: { strings: string[]; values: unknown[] }) => {
        sql.push(`${q.strings.join('?')} ${JSON.stringify(q.values)}`);
        return Promise.resolve(sql.length === 1 ? 2 : 5);
      }),
    };
    const scheduler = new DailySummaryScheduler(
      prisma as never,
      {} as never,
      {} as never,
    );
    await expect(scheduler.sweep()).resolves.toEqual({
      recipients: 2,
      events: 5,
    });
    expect(sql[0]).toContain('DELETE FROM notification_recipients');
    expect(sql[0]).toContain("bu.status = 'removed'");
    expect(sql[0]).toContain('[30]');
    expect(sql[1]).toContain("provider = 'whatsapp'");
    expect(sql[1]).toContain('[90]');
  });
});
