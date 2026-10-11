import { Logger } from '@nestjs/common';
import { BillingNoticeService } from './billing-notice.service';
import { createFakeBillingDb } from '../../../test/helpers/fake-billing-db';

/**
 * The invoice email (Razorpay brief §8.7): once per document, PDF attached,
 * through MailService so `MAIL_DELIVERY=off` suppresses it, and `emailed_at`
 * stamped only on a real send.
 */
function setup(suppressed: boolean) {
  const db = createFakeBillingDb({
    user: [{ id: 'u-owner', email: 'owner@example.test', name: 'Asha' }],
  });
  const mail = {
    sendBillingNotice: jest
      .fn()
      .mockResolvedValue({ success: true, suppressed }),
  };
  const doc = {
    id: 'inv-1',
    kind: 'invoice',
    number: 'OC/26-27/000001',
    restaurantId: 'biz-1',
    totalPaise: 82_482,
    description: 'ocopus Growth plan, monthly, 12 Oct – 11 Nov 2026',
    restaurant: { name: 'Masala Junction', type: 'restaurant', slug: 'masala' },
  };
  const invoices = {
    forEmail: jest.fn().mockResolvedValue({ doc, billingUserId: 'u-owner' }),
    renderPdf: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.7')),
    markEmailed: jest.fn(),
  };
  const service = new BillingNoticeService(
    db as any,
    mail as any,
    invoices as any,
  );
  return { db, mail, invoices, service };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('notifyInvoice', () => {
  it('sends once with the PDF attached and stamps emailed_at', async () => {
    const t = setup(false);
    await expect(t.service.notifyInvoice('inv-1')).resolves.toBe('sent');
    expect(t.mail.sendBillingNotice).toHaveBeenCalledWith(
      'owner@example.test',
      expect.objectContaining({
        subject: 'Masala Junction: tax invoice OC/26-27/000001',
      }),
      'notice:invoice:inv-1:u-owner',
      [
        {
          filename: 'OC-26-27-000001.pdf',
          content: expect.any(Buffer),
          contentType: 'application/pdf',
        },
      ],
    );
    expect(t.invoices.markEmailed).toHaveBeenCalledWith('inv-1', 'biz-1');
    await expect(t.service.notifyInvoice('inv-1')).resolves.toBe('duplicate');
    expect(t.mail.sendBillingNotice).toHaveBeenCalledTimes(1);
  });

  it('MAIL_DELIVERY=off: recorded as suppressed, never stamped as emailed', async () => {
    const t = setup(true);
    await expect(t.service.notifyInvoice('inv-1')).resolves.toBe('suppressed');
    expect(t.invoices.markEmailed).not.toHaveBeenCalled();
    expect(t.db.tables.noticeDelivery[0]).toMatchObject({
      noticeKey: 'invoice:inv-1',
      status: 'suppressed',
    });
  });
});
