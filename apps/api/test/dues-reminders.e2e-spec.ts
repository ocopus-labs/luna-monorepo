// RX-69 dues reminders on pos_test, over the real services and database:
//
// 1. A customer owes on account (an opening balance from the old system,
//    20 days past due) and has an email on file (an `example.test` address).
// 2. Receivables lists them as overdue and "due a reminder"; the preview
//    shows the masked address and the message with a placeholder link.
// 3. Sending by hand writes one reminder row (manual, the sender, the
//    balance and overdue exactly as Receivables shows them) and one
//    statement link (only the token's hash stored), and the email goes to
//    the mail sink below (never a real mailbox: MAIL_DELIVERY=off and the
//    sink replaces delivery entirely), carrying the link.
// 4. Opening the link (the public controller) shows the same balance and the
//    open bill, the business name, no contact details; it counts the open.
// 5. A second send within the hour is skipped ("recent"); the log lists the
//    first reminder with the sender's name and the open.
// 6. A wrong token is the same 404; a newer link replaces the older one
//    (404); a receipt clearing the balance revokes the link (`cleared`).
// 7. Nothing fires on its own: the scheduler skips a business whose schedule
//    is off (the default).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/dues-reminders.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');
process.env.MAIL_DELIVERY = 'off';
// No SMS / WhatsApp here, whatever the developer's .env says.
delete process.env.DUES_SMS_ENABLE;
delete process.env.WHATSAPP_GUEST_ENABLE;

import { Logger, NotFoundException } from '@nestjs/common';
import { USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CashDrawerService } from 'src/modules/cash-drawer';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { buildEncryptedCustomerPii } from 'src/lib/crypto/customer-pii';
import { hashStatementToken } from 'src/lib/receivables';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { ReceivablesService } from 'src/modules/receivables';
import { StatementLinkService } from 'src/modules/receivables/statement-link.service';
import { DuesReminderSender } from 'src/modules/receivables/dues-reminder-sender';
import { DuesReminderService } from 'src/modules/receivables/dues-reminder.service';
import { DuesReminderScheduler } from 'src/modules/receivables/dues-reminder.scheduler';
import { StatementPublicController } from 'src/modules/receivables/dues-reminder.controller';
import { purgeBusinesses } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

/** The test mail sink: records what would have been sent; nothing leaves. */
interface SunkMail {
  to: string;
  subject: string;
  actions: { label: string; url: string }[];
  idempotencyKey?: string;
}

d(
  'RX-69 dues reminders on pos_test (send by hand → open the statement link)',
  () => {
    let prisma: PrismaService;
    let receivables: ReceivablesService;
    let links: StatementLinkService;
    let reminders: DuesReminderService;
    let scheduler: DuesReminderScheduler;
    let publicApi: StatementPublicController;
    const sink: SunkMail[] = [];
    const run = randomUUID().slice(0, 8);
    const ownerId = randomUUID();
    const businessId = randomUUID();
    let customerId = '';
    const email = `dues-${run}@example.test`;
    const tz = 'Asia/Kolkata';
    const MANAGER = { userId: ownerId, role: USER_ROLES.MANAGER };
    const tokenOf = (u: string) => decodeURIComponent(u.split('/').pop() ?? '');

    beforeAll(async () => {
      Logger.overrideLogger(['error']);
      prisma = new PrismaService();
      await prisma.$connect();
      await prisma.user.create({
        data: {
          id: ownerId,
          email: `dues-owner-${run}@example.test`,
          name: 'Meera Rao',
        },
      });
      await prisma.business.create({
        data: {
          id: businessId,
          name: `Kirana Dues ${run}`,
          slug: `kirana-dues-${run}`,
          type: 'retail',
          timezone: tz,
          currency: 'INR',
          ownerId,
          address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
          contact: {},
          businessInfo: {},
          enabledFeatures: ['pos'],
          settings: {
            upi: {
              enabled: true,
              vpa: 'kirana@okbank',
              merchantName: 'Kirana',
            },
          },
        } as never,
      });
      const customer = await prisma.customer.create({
        data: {
          businessId,
          name: `Asha Traders ${run}`,
          createdBy: ownerId,
          creditLimit: '50000.00',
          creditDays: 15,
          ...buildEncryptedCustomerPii({
            phone: '+919812345678',
            email,
            address: null,
            taxId: null,
          }),
        } as never,
      });
      customerId = customer.id;
      const today = formatDateOnlyInTz(new Date(), tz);
      const asOf = new Date(`${today}T00:00:00.000Z`);
      asOf.setUTCDate(asOf.getUTCDate() - 20);
      await prisma.customerOpeningBalance.create({
        data: {
          businessId,
          customerId,
          amount: '1250.50',
          currency: 'INR',
          asOf,
          createdBy: ownerId,
        },
      });

      receivables = new ReceivablesService(
        prisma,
        new CashDrawerService(prisma),
        new PdfService(),
        { send: () => Promise.resolve(undefined) } as never,
      );
      links = new StatementLinkService(prisma, receivables);
      const mailSink = {
        sendGuestNotice: (
          to: string,
          copy: { subject: string; actions: { label: string; url: string }[] },
          _lang: string,
          opts: { idempotencyKey?: string },
        ) => {
          sink.push({
            to,
            subject: copy.subject,
            actions: copy.actions,
            idempotencyKey: opts.idempotencyKey,
          });
          return Promise.resolve({
            success: true,
            message: 'sunk',
            suppressed: false,
          });
        },
      };
      const sender = new DuesReminderSender(prisma, mailSink as never);
      sender.env = {};
      reminders = new DuesReminderService(prisma, receivables, links, sender);
      scheduler = new DuesReminderScheduler(prisma, receivables, reminders);
      publicApi = new StatementPublicController(links);
    });

    afterAll(async () => {
      await purgeBusinesses(prisma, [businessId]);
      await prisma.user.deleteMany({ where: { id: ownerId } });
      await prisma.$disconnect();
    });

    it('1–2. Receivables lists them overdue and due a reminder; the preview masks the address', async () => {
      const list = await receivables.list(businessId, {
        filter: 'remind',
        limit: 25,
        offset: 0,
      });
      const row = list.customers.find((c) => c.customerId === customerId);
      expect(row).toBeDefined();
      expect(row?.balance).toBe('1250.50');
      expect(row?.overdue).toBe('1250.50');
      expect(row?.remindDue).toBe(true);
      expect(row?.lastRemindedAt).toBeNull();

      const preview = await reminders.preview(businessId, [customerId]);
      expect(preview.sendable).toBe(1);
      const r = preview.recipients[0];
      expect(r.routes).toEqual([{ channel: 'email', to: `d•••@example.test` }]);
      expect(JSON.stringify(preview)).not.toContain(email);
      expect(JSON.stringify(preview)).not.toContain('9812345678');
      expect(preview.message.subject).toContain('₹1,250.50');
      expect(preview.message.actionLabel).toBe('See your statement');
      expect(preview.message.sms).toBeNull();
      expect(sink).toHaveLength(0);
    });

    let firstUrl = '';

    it('3. sending by hand logs one reminder at the Receivables figures and mails the link to the sink', async () => {
      const res = await reminders.sendManual(businessId, [customerId], MANAGER);
      expect(res).toMatchObject({ sent: 1, skipped: 0, failed: 0 });
      expect(sink).toHaveLength(1);
      expect(sink[0].to).toBe(email);
      expect(sink[0].to.endsWith('@example.test')).toBe(true);
      firstUrl = sink[0].actions[0].url;
      expect(firstUrl).toMatch(/\/statement\/[A-Za-z0-9_-]{43}$/);

      const rows = await prisma.receivableReminder.findMany({
        where: { businessId },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        customerId,
        trigger: 'manual',
        sentBy: ownerId,
        status: 'sent',
        channels: ['email'],
        currency: 'INR',
        weekKey: null,
      });
      expect(rows[0].balance.toFixed(2)).toBe('1250.50');
      expect(rows[0].overdue.toFixed(2)).toBe('1250.50');
      expect(sink[0].idempotencyKey).toBe(`dues-reminder-${rows[0].id}`);

      const link = await prisma.customerStatementLink.findFirstOrThrow({
        where: { businessId, customerId },
      });
      expect(link.tokenHash).toBe(hashStatementToken(tokenOf(firstUrl)));
      expect(JSON.stringify(link)).not.toContain(tokenOf(firstUrl));
      const audit = await prisma.auditLog.findFirst({
        where: { businessId, action: 'receivables.reminder_sent' },
      });
      expect(JSON.stringify(audit?.details)).not.toContain('example.test');
    });

    it('4. opening the link shows the same balance and bill, the business, no contact details', async () => {
      const st = await publicApi.statement(tokenOf(firstUrl));
      const detail = await receivables.customerDetail(businessId, customerId);
      expect(st.balance).toBe(detail.receivable.balance);
      expect(st.overdue).toBe(detail.receivable.overdue);
      expect(st.business.name).toBe(`Kirana Dues ${run}`);
      expect(st.customer.name).toBe(`Asha Traders ${run}`);
      expect(st.openBills).toHaveLength(1);
      expect(st.openBills[0]).toMatchObject({
        kind: 'opening',
        outstanding: '1250.50',
        daysPastDue: 20,
      });
      expect(st.upiPayUrl).toContain('pa=kirana%40okbank');
      expect(st.upiPayUrl).toContain('am=1250.50');
      const text = JSON.stringify(st);
      expect(text).not.toContain(email);
      expect(text).not.toContain('9812345678');
      const link = await prisma.customerStatementLink.findFirstOrThrow({
        where: { businessId, customerId },
      });
      expect(link.openCount).toBe(1);
    });

    it('5. a second send within the hour is skipped; the log names the sender and the open', async () => {
      const again = await reminders.sendManual(
        businessId,
        [customerId],
        MANAGER,
      );
      expect(again).toMatchObject({ sent: 0, skipped: 1 });
      expect(again.results[0].skip).toBe('recent');
      expect(sink).toHaveLength(1);
      const log = await reminders.log(businessId, customerId);
      expect(log.reminders).toHaveLength(1);
      expect(log.reminders[0]).toMatchObject({
        trigger: 'manual',
        sentByName: 'Meera Rao',
        status: 'sent',
        balance: '1250.50',
      });
      expect(log.reminders[0].openedAt).not.toBeNull();
    });

    it('6. a wrong token, a replaced link and a cleared balance are the same 404', async () => {
      const miss = (t: string) =>
        publicApi.statement(t).then(
          () => 'opened',
          (e: unknown) =>
            e instanceof NotFoundException
              ? (e.getResponse() as { code: string }).code
              : 'other',
        );
      expect(await miss('x'.repeat(43))).toBe('STATEMENT_LINK_NOT_FOUND');
      expect(await miss('not-a-token')).toBe('STATEMENT_LINK_NOT_FOUND');

      // A newer reminder (an hour on) replaces the link.
      await prisma.receivableReminder.updateMany({
        where: { businessId },
        data: { createdAt: new Date(Date.now() - 2 * 3_600_000) },
      });
      await reminders.sendManual(businessId, [customerId], MANAGER);
      expect(sink).toHaveLength(2);
      expect(await miss(tokenOf(firstUrl))).toBe('STATEMENT_LINK_NOT_FOUND');
      const secondToken = tokenOf(sink[1].actions[0].url);
      expect((await publicApi.statement(secondToken)).balance).toBe('1250.50');

      // The customer pays it all: the link stops and is revoked as cleared.
      await receivables.createReceipt(
        businessId,
        {
          customerId,
          amount: 1250.5,
          method: 'upi',
          reference: '998877665544',
          idempotencyKey: `dues-${run}-pay`,
        } as never,
        MANAGER,
      );
      expect(await miss(secondToken)).toBe('STATEMENT_LINK_NOT_FOUND');
      const live = await prisma.customerStatementLink.findFirstOrThrow({
        where: { businessId, tokenHash: hashStatementToken(secondToken) },
      });
      expect(live.revokedReason).toBe('cleared');
    });

    it('7. nothing fires on its own: the schedule is off by default', async () => {
      expect(
        await prisma.receivableReminderSettings.findUnique({
          where: { businessId },
        }),
      ).toBeNull();
      const r = await scheduler.runOne(businessId, null, new Date());
      expect(r).toEqual({ looked: false, sent: 0, skipped: 0 });
      expect(sink).toHaveLength(2);
    });
  },
);
