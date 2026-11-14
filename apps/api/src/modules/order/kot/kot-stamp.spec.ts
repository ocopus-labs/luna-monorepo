/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- jest mock args are untyped */
// CQ-2: a later round's KOT carries only the round's new lines and is not a
// reprint; an explicit reprint (or a print with nothing new) carries all.
// The fake order row is mutated in place by the stamp, so consecutive prints
// on one `fakePrisma` see the earlier rounds, as the real row would.
jest.mock('../order.gateway', () => ({ OrderGateway: class OrderGateway {} }));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common'),
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));
jest.mock('src/lib/menu/menu-name-translations', () => ({
  ...jest.requireActual('src/lib/menu/menu-name-translations'),
  loadMenuNameTranslations: jest.fn(() => Promise.resolve(new Map())),
}));

import {
  BIZ,
  ch10Service,
  fakePrisma,
  line,
  muteLoggers,
  orderRow,
  type Row,
} from '../../../../test/helpers/order-ch10-harness';

muteLoggers();

const ids = (res: { kot: { items: unknown[] } }) =>
  (res.kot.items as Row[]).map((i) => i.id);
const lastWrite = (prisma: Row): Row =>
  prisma.order.updateMany.mock.calls.at(-1)[0];
const lastAudit = (prisma: Row): Row =>
  (lastWrite(prisma).data.auditTrail as Row[]).at(-1);

/** A table order with two rounds' worth of lines: a, b first; c, d added later. */
function twoRounds() {
  const row = orderRow({ items: [line('a'), line('b')] });
  const prisma = fakePrisma({ orders: [row] });
  const { service } = ch10Service(prisma);
  const addRound = (...lines: Row[]) => (row.items as Row[]).push(...lines);
  return { row, prisma, service, addRound };
}

describe('KOT rounds (CQ-2)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-11-14T07:00:00.000Z') });
  });
  afterEach(() => jest.useRealTimers());

  it('the first print carries every kitchen line as round 1', async () => {
    const { prisma, service, row } = twoRounds();
    const res = await service.printKot(BIZ, 'o-1', 'u-1');
    expect(res.kot).toMatchObject({ isReprint: false, round: 1 });
    expect(res.message).toBe('KOT print logged');
    expect(ids(res)).toEqual(['a', 'b']);
    expect((row.items as Row[]).map((i) => i.kotRound)).toEqual([1, 1]);
    expect(lastAudit(prisma)).toMatchObject({
      action: 'order.kot_printed',
      details: { lineIds: ['a', 'b'] },
    });
  });

  it('round 2 prints only the new lines, not marked as a reprint', async () => {
    const { prisma, service, row, addRound } = twoRounds();
    await service.printKot(BIZ, 'o-1', 'u-1');
    jest.setSystemTime(new Date('2026-11-14T07:20:00.000Z'));
    addRound(line('c'), line('d'));
    const res = await service.printKot(BIZ, 'o-1', 'u-1');
    expect(res.kot).toMatchObject({ isReprint: false, round: 2 });
    expect(res.kot.reprintedAt).toBeUndefined();
    expect(ids(res)).toEqual(['c', 'd']);
    expect(lastAudit(prisma)).toMatchObject({
      action: 'order.kot_printed',
      details: { lineIds: ['c', 'd'] },
    });
    expect(
      (row.items as Row[]).map((i) => [i.id, i.kotRound, i.kotPrintedAt]),
    ).toEqual([
      ['a', 1, '2026-11-14T07:00:00.000Z'],
      ['b', 1, '2026-11-14T07:00:00.000Z'],
      ['c', 2, '2026-11-14T07:20:00.000Z'],
      ['d', 2, '2026-11-14T07:20:00.000Z'],
    ]);
  });

  it('tells the KDS about the stamped round, and nothing on a reprint', async () => {
    const row = orderRow({ items: [line('a')] });
    const prisma = fakePrisma({ orders: [row] });
    const gateway = { emitOrderUpdated: jest.fn() };
    const { service } = ch10Service(prisma);
    (service as unknown as Row).orderGateway = gateway;
    await service.printKot(BIZ, 'o-1', 'u-1');
    expect(gateway.emitOrderUpdated).toHaveBeenCalledTimes(1);
    expect(gateway.emitOrderUpdated).toHaveBeenCalledWith(
      BIZ,
      expect.objectContaining({ id: 'o-1' }),
    );
    await service.reprintKot(BIZ, 'o-1', 'u-1');
    expect(gateway.emitOrderUpdated).toHaveBeenCalledTimes(1);
  });

  it('an explicit reprint carries every line, with the latest round', async () => {
    const { prisma, service, addRound } = twoRounds();
    await service.printKot(BIZ, 'o-1', 'u-1');
    addRound(line('c'));
    await service.printKot(BIZ, 'o-1', 'u-1');
    const res = await service.reprintKot(BIZ, 'o-1', 'u-1');
    expect(res.kot).toMatchObject({ isReprint: true, round: 2 });
    expect(res.message).toBe('KOT reprint logged');
    expect(ids(res)).toEqual(['a', 'b', 'c']);
    expect(lastAudit(prisma)).toMatchObject({
      action: 'order.kot_reprinted',
      details: { lineIds: ['a', 'b', 'c'] },
    });
    expect(Object.keys(lastWrite(prisma).data)).toEqual(['auditTrail']);
  });

  it('a print with nothing new is a reprint of every line (a second till, a retry)', async () => {
    const { prisma, service } = twoRounds();
    await service.printKot(BIZ, 'o-1', 'u-1');
    const res = await service.printKot(BIZ, 'o-1', 'u-1');
    expect(res.kot).toMatchObject({ isReprint: true, round: 1 });
    expect(ids(res)).toEqual(['a', 'b']);
    expect(lastAudit(prisma).action).toBe('order.kot_reprinted');
  });

  it('cancelled and ready-to-serve lines are on no ticket', async () => {
    const { service, addRound } = twoRounds();
    await service.printKot(BIZ, 'o-1', 'u-1');
    addRound(
      line('c'),
      line('x', { status: 'cancelled' }),
      line('w', { readyToServe: true, status: 'ready' }),
    );
    const round2 = await service.printKot(BIZ, 'o-1', 'u-1');
    expect(ids(round2)).toEqual(['c']);
    const reprint = await service.reprintKot(BIZ, 'o-1', 'u-1');
    expect(ids(reprint)).toEqual(['a', 'b', 'c']);
  });

  it('a voided round-1 line keeps its round; the next round still counts on', async () => {
    const { row, service, addRound } = twoRounds();
    await service.printKot(BIZ, 'o-1', 'u-1');
    (row.items as Row[])[0].status = 'cancelled';
    addRound(line('c'));
    const res = await service.printKot(BIZ, 'o-1', 'u-1');
    expect(res.kot.round).toBe(2);
    expect(ids(res)).toEqual(['c']);
  });

  it('an order printed before lines were stamped keeps the old rule (a reprint)', async () => {
    const row = orderRow({
      items: [line('a'), line('c')],
      auditTrail: [{ action: 'order.kot_printed', performedBy: 'u-0' }],
    });
    const prisma = fakePrisma({ orders: [row] });
    const { service } = ch10Service(prisma);
    const res = await service.printKot(BIZ, 'o-1', 'u-1');
    expect(res.kot.isReprint).toBe(true);
    expect(ids(res)).toEqual(['a', 'c']);
  });

  it('offline: the device ticket lines are stamped and audited as before; a later round is a print', async () => {
    const { prisma, service, row, addRound } = twoRounds();
    const ctx = {
      online: false,
      capturedAt: new Date('2026-11-14T05:00:00.000Z'),
      flags: new Set<string>(),
      commit: jest.fn(() => Promise.resolve()),
    };
    await service.printKot(BIZ, 'o-1', 'u-1', ctx as never, {
      printedAt: '2026-11-14T05:01:00.000Z',
      lineIds: ['a', 'b'],
    });
    addRound(line('c'));
    // The device's round-2 ticket listed `b` again (it was on it already)
    // and the new `c`: the device's lines are recorded, only `c` is stamped.
    await service.printKot(BIZ, 'o-1', 'u-1', ctx as never, {
      printedAt: '2026-11-14T05:10:00.000Z',
      lineIds: ['b', 'c'],
    });
    expect(lastAudit(prisma)).toEqual({
      action: 'order.kot_printed',
      performedBy: 'u-1',
      performedAt: '2026-11-14T05:10:00.000Z',
      details: {
        lineIds: ['b', 'c'],
        source: 'offline',
        printedAt: '2026-11-14T05:10:00.000Z',
      },
    });
    expect(
      (row.items as Row[]).map((i) => [i.id, i.kotRound, i.kotPrintedAt]),
    ).toEqual([
      ['a', 1, '2026-11-14T05:01:00.000Z'],
      ['b', 1, '2026-11-14T05:01:00.000Z'],
      ['c', 2, '2026-11-14T05:10:00.000Z'],
    ]);
  });
});
