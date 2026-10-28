/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/menu', () => ({ MenuService: class MenuService {} }));
jest.mock('src/modules/order', () => ({ OrderService: class OrderService {} }));
jest.mock('src/modules/mail', () => ({ MailService: class MailService {} }));
jest.mock('src/modules/notification', () => ({
  NotificationService: class NotificationService {},
  SmsComposerRegistry: class SmsComposerRegistry {},
}));
jest.mock('src/modules/guest-notify', () => ({
  GuestChannelsService: class GuestChannelsService {},
}));

import { isCiphertextEnvelope } from 'src/lib/crypto/field-encryption';
import {
  ACTOR,
  BIZ,
  codeOf,
  dueIn,
  makeMocks,
  ticketRow,
  useFieldEncryptionKey,
} from '../../../test/helpers/fake-alteration-env';

/**
 * CS-1b characterization of `update` (an open ticket's details, never its
 * status or charge), recorded against the RX-49 code before the refactor:
 * what is written, in which order the changes are listed in the audit row
 * (ids and field names only), and what is refused.
 */

useFieldEncryptionKey();

const written = (m: ReturnType<typeof makeMocks>) =>
  m.tx.alterationTicket.updateMany.mock.calls[0][0];

describe('update', () => {
  it.each(['collected', 'cancelled'])(
    'a %s ticket can’t be changed',
    async (status) => {
      const m = makeMocks({ tickets: [ticketRow({ status })] });
      expect(
        await codeOf(m.service.update(BIZ, ACTOR, 't-1', { notes: 'x' })),
      ).toBe('ALTERATION_STATUS_INVALID');
      expect(m.prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('nothing to change: no transaction, the ticket comes back', async () => {
    const m = makeMocks({ tickets: [ticketRow()] });
    const t = await m.service.update(BIZ, ACTOR, 't-1', {});
    expect(t.id).toBe('t-1');
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
    expect(m.audits).toEqual([]);
  });

  it('every field: the write (open statuses only) and the audit row', async () => {
    const m = makeMocks({ tickets: [ticketRow()] });
    const due = dueIn(5);
    await m.service.update(BIZ, ACTOR, 't-1', {
      work: ['taper', 'hem'],
      description: 'Taper 1 cm',
      measurements: [{ label: 'Waist', value: '32' }],
      notes: 'new note',
      tailorUserId: 'u-tailor',
      tailorName: '',
      dueDate: due,
      notifyCustomer: true,
      locale: 'mr',
    } as never);
    const { where, data } = written(m);
    expect(where).toEqual({
      id: 't-1',
      businessId: BIZ,
      status: { in: ['received', 'in_progress', 'ready'] },
    });
    expect(Object.keys(data)).toEqual([
      'work',
      'description',
      'measurements',
      'notes',
      'tailorUserId',
      'tailorName',
      'dueDate',
      'notifyCustomer',
      'locale',
    ]);
    expect(data).toMatchObject({
      tailorUserId: 'u-tailor',
      tailorName: null,
      dueDate: new Date(`${due}T00:00:00Z`),
      notifyCustomer: true,
      locale: 'mr',
    });
    expect({
      work: data.work,
      description: data.description,
    }).toMatchSnapshot();
    expect(isCiphertextEnvelope(data.measurements)).toBe(true);
    expect(isCiphertextEnvelope(data.notes)).toBe(true);
    expect(m.prisma.businessUser.findFirst.mock.calls[0][0].where).toEqual({
      businessId: BIZ,
      userId: 'u-tailor',
      status: 'active',
    });
    expect(m.audits).toEqual([
      {
        action: 'alteration.updated',
        inTx: true,
        details: {
          ticketNumber: 7,
          changed: [
            'work',
            'description',
            'measurements',
            'notes',
            'tailor',
            'dueDate',
            'notifyCustomer',
            'locale',
          ],
        },
      },
    ]);
  });

  it('new work alone re-derives the description from the stored one', async () => {
    const m = makeMocks({
      tickets: [ticketRow({ description: 'Keep the hem straight' })],
    });
    await m.service.update(BIZ, ACTOR, 't-1', { work: ['taper'] } as never);
    expect(written(m).data).toMatchSnapshot();
    expect(m.audits[0].details.changed).toEqual(['work']);
  });

  it('a description alone is checked against the stored work', async () => {
    const m = makeMocks({ tickets: [ticketRow()] });
    await m.service.update(BIZ, ACTOR, 't-1', { description: 'Shorter' });
    expect(written(m).data).toMatchSnapshot();
    expect(m.audits[0].details.changed).toEqual(['description']);
  });

  it('a cleared description (null) is written', async () => {
    const m = makeMocks({ tickets: [ticketRow({ description: 'Old' })] });
    await m.service.update(BIZ, ACTOR, 't-1', { description: null });
    expect(written(m).data).toMatchSnapshot();
  });

  it('notes cleared to empty are stored as null', async () => {
    const m = makeMocks({ tickets: [ticketRow()] });
    await m.service.update(BIZ, ACTOR, 't-1', { notes: '' });
    expect(written(m).data).toEqual({ notes: null });
  });

  it('the stored past due date may be kept; another past date is refused', async () => {
    const past = '2026-01-05';
    const m = makeMocks({
      tickets: [ticketRow({ dueDate: new Date(`${past}T00:00:00Z`) })],
    });
    await m.service.update(BIZ, ACTOR, 't-1', { dueDate: past });
    expect(written(m).data).toEqual({
      dueDate: new Date(`${past}T00:00:00Z`),
    });
    expect(
      await codeOf(
        m.service.update(BIZ, ACTOR, 't-1', { dueDate: '2026-01-04' }),
      ),
    ).toBe('ALTERATION_INVALID');
  });

  it('a tailor who isn’t an active member is refused before any write', async () => {
    const m = makeMocks({ tickets: [ticketRow()] });
    m.prisma.businessUser.findFirst.mockResolvedValueOnce(null);
    expect(
      await codeOf(
        m.service.update(BIZ, ACTOR, 't-1', { tailorUserId: 'u-x' }),
      ),
    ).toBe('ALTERATION_INVALID');
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('notifyCustomer on a ticket without a customer is ALTERATION_INVALID', async () => {
    const m = makeMocks({ tickets: [ticketRow({ customerId: null })] });
    expect(
      await codeOf(
        m.service.update(BIZ, ACTOR, 't-1', { notifyCustomer: true }),
      ),
    ).toBe('ALTERATION_INVALID');
    await m.service.update(BIZ, ACTOR, 't-1', { notifyCustomer: false });
    expect(written(m).data).toEqual({ notifyCustomer: false });
  });

  it('a lost race (count 0) is ALTERATION_STATUS_INVALID and audits nothing', async () => {
    const m = makeMocks({ tickets: [ticketRow()], txUpdateCount: 0 });
    expect(
      await codeOf(m.service.update(BIZ, ACTOR, 't-1', { locale: 'hi' })),
    ).toBe('ALTERATION_STATUS_INVALID');
    expect(m.audits).toEqual([]);
  });
});
