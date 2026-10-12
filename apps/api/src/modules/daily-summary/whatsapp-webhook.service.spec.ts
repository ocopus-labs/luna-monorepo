/* eslint-disable @typescript-eslint/no-unsafe-assignment -- jest mocks and fake-db rows are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { notificationAddressHash } from 'src/lib/whatsapp';
import { STOP_REPLY, WhatsappWebhookService } from './whatsapp-webhook.service';

/** WA-04: dedupe on webhook_events, forward-only statuses, STOP. */

function setup(seen: Set<string> = new Set()) {
  const stored: { key: string; payload: string }[] = [];
  const prisma = {
    // The INSERT … ON CONFLICT DO NOTHING RETURNING id.
    $queryRaw: jest.fn(
      (strings: TemplateStringsArray, ...values: unknown[]) => {
        const key = values[2] as string;
        if (seen.has(key)) return Promise.resolve([]);
        seen.add(key);
        stored.push({ key, payload: values[3] as string });
        return Promise.resolve([{ id: `evt-${stored.length}` }]);
      },
    ),
    $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
    webhookEvent: {
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findUnique: jest.fn(),
    },
    dailySummaryDelivery: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    notificationRecipient: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'rec-1', restaurantId: 'biz-1', userId: 'u-1' },
        { id: 'rec-2', restaurantId: 'biz-2', userId: 'u-1' },
      ]),
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const whatsapp = {
    sendText: jest.fn().mockResolvedValue({ ok: true, messageId: 'wamid.r' }),
  };
  return {
    service: new WhatsappWebhookService(prisma as never, whatsapp as never),
    prisma,
    whatsapp,
    stored,
  };
}

describe('WhatsappWebhookService', () => {
  it('moves a delivery forward only', async () => {
    const { service, prisma } = setup();
    await service.handle([
      { kind: 'status', messageId: 'wamid.1', status: 'delivered' },
    ]);
    expect(prisma.dailySummaryDelivery.updateMany).toHaveBeenCalledWith({
      where: {
        providerMessageId: 'wamid.1',
        status: { in: ['queued', 'sent'] },
      },
      data: { status: 'delivered' },
    });
    await service.handle([
      {
        kind: 'status',
        messageId: 'wamid.1',
        status: 'failed',
        errorCode: 131026,
      },
    ]);
    expect(prisma.dailySummaryDelivery.updateMany).toHaveBeenLastCalledWith({
      where: {
        providerMessageId: 'wamid.1',
        status: { in: ['queued', 'sent', 'delivered'] },
      },
      data: { status: 'failed', error: 'whatsapp:131026' },
    });
  });

  it('applies a retried event once', async () => {
    const seen = new Set<string>();
    const { service, prisma } = setup(seen);
    const e = {
      kind: 'status' as const,
      messageId: 'wamid.9',
      status: 'read' as const,
    };
    await expect(service.handle([e])).resolves.toEqual({
      processed: 1,
      duplicates: 0,
    });
    await expect(service.handle([e])).resolves.toEqual({
      processed: 0,
      duplicates: 1,
    });
    expect(prisma.dailySummaryDelivery.updateMany).toHaveBeenCalledTimes(1);
  });

  it('STOP stops the number in every business, skips queued sends and replies once', async () => {
    const { service, prisma, whatsapp, stored } = setup();
    await service.handle([
      {
        kind: 'inbound',
        messageId: 'wamid.in',
        from: '+919876543210',
        text: ' stop ',
      },
    ]);
    const hash = notificationAddressHash('whatsapp', '+919876543210');
    expect(prisma.notificationRecipient.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          addressHash: hash,
          channel: 'whatsapp',
          status: { in: ['active', 'pending'] },
        },
      }),
    );
    expect(prisma.notificationRecipient.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['rec-1', 'rec-2'] }, addressHash: hash },
      data: expect.objectContaining({
        status: 'stopped',
        stoppedVia: 'stop_keyword',
      }),
    });
    expect(prisma.dailySummaryDelivery.updateMany).toHaveBeenCalledWith({
      where: { recipientId: { in: ['rec-1', 'rec-2'] }, status: 'queued' },
      data: { status: 'skipped', error: 'stopped' },
    });
    expect(whatsapp.sendText).toHaveBeenCalledTimes(1);
    expect(whatsapp.sendText).toHaveBeenCalledWith('+919876543210', STOP_REPLY);
    // What we keep of the inbound message: no number, no text.
    expect(stored[0].payload).not.toContain('9876543210');
    expect(stored[0].payload).toContain('"stop":true');
  });

  it('ignores any other inbound text', async () => {
    const { service, prisma, whatsapp } = setup();
    await service.handle([
      {
        kind: 'inbound',
        messageId: 'wamid.x',
        from: '+919876543210',
        text: 'stop sending the bill',
      },
    ]);
    expect(prisma.notificationRecipient.updateMany).not.toHaveBeenCalled();
    expect(whatsapp.sendText).not.toHaveBeenCalled();
  });
});
