import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ResourceService } from './resource.service';

const REST = 'r-1';
const ACTOR = 'u-1';

const makePrismaMock = () => ({
  resource: {
    findMany: jest.fn().mockResolvedValue([]),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  appointment: { count: jest.fn().mockResolvedValue(0) },
});

const makeAuditMock = () => ({ create: jest.fn() });

const room = (over: Record<string, unknown> = {}) => ({
  id: 'res-1',
  restaurantId: REST,
  name: 'Room 1',
  type: 'room',
  status: 'active',
  sortOrder: 0,
  notes: null,
  ...over,
});

function duplicateName() {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
  });
}

describe('ResourceService', () => {
  let svc: ResourceService;
  let prisma: ReturnType<typeof makePrismaMock>;
  let audit: ReturnType<typeof makeAuditMock>;

  beforeEach(() => {
    prisma = makePrismaMock();
    audit = makeAuditMock();
    // These resolve rather than return: the service chains `.catch()` straight
    // onto them to turn a P2002 into a sentence, so a plain object is not
    // enough.
    prisma.resource.create.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'res-1', ...data }),
    );
    prisma.resource.update.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(room(data)),
    );
    svc = new ResourceService(prisma as never, audit as never);
  });

  describe('tenant isolation', () => {
    it('scopes the list by restaurant', async () => {
      await svc.list(REST);
      const [{ where }] = prisma.resource.findMany.mock.calls[0] as [
        { where: Record<string, unknown> },
      ];
      expect(where.restaurantId).toBe(REST);
    });

    it('scopes a lookup by restaurant, never by id alone', async () => {
      prisma.resource.findFirst.mockResolvedValue(null);
      await expect(svc.get(REST, 'res-9')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.resource.findFirst).toHaveBeenCalledWith({
        where: { id: 'res-9', restaurantId: REST },
      });
    });

    it('refuses to update a resource from another business', async () => {
      prisma.resource.findFirst.mockResolvedValue(null);
      await expect(
        svc.update(REST, ACTOR, 'res-elsewhere', { name: 'Mine now' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.resource.update).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    it('returns them in the salon’s own order', async () => {
      // Availability fills resources in this order too, so the diary matches
      // how the floor actually gets used.
      await svc.list(REST);
      const [{ orderBy }] = prisma.resource.findMany.mock.calls[0] as [
        { orderBy: unknown },
      ];
      expect(orderBy).toEqual([{ sortOrder: 'asc' }, { name: 'asc' }]);
    });

    it('filters by status when asked', async () => {
      await svc.list(REST, { status: 'active' });
      const [{ where }] = prisma.resource.findMany.mock.calls[0] as [
        { where: Record<string, unknown> },
      ];
      expect(where.status).toBe('active');
    });

    it('returns everything when no status is given', async () => {
      await svc.list(REST);
      const [{ where }] = prisma.resource.findMany.mock.calls[0] as [
        { where: Record<string, unknown> },
      ];
      expect('status' in where).toBe(false);
    });
  });

  describe('create', () => {
    it('defaults to an active chair at the front of the list', async () => {
      const created = await svc.create(REST, ACTOR, { name: 'Chair 3' });
      expect(created).toMatchObject({
        restaurantId: REST,
        name: 'Chair 3',
        type: 'chair',
        sortOrder: 0,
      });
    });

    it('trims the name', async () => {
      const created = await svc.create(REST, ACTOR, { name: '  Room 2  ' });
      expect(created.name).toBe('Room 2');
    });

    it('turns a duplicate name into a sentence', async () => {
      // `@@unique([restaurantId, name])`. Two chairs called "Chair 1" is a
      // data-entry slip, and P2002 is not something a receptionist can read.
      prisma.resource.create.mockRejectedValue(duplicateName());
      await expect(
        svc.create(REST, ACTOR, { name: 'Chair 1' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('audits the creation', async () => {
      await svc.create(REST, ACTOR, { name: 'Room 2', type: 'room' });
      const [restaurantId, actorId, action] = audit.create.mock.calls[0] as [
        string,
        string,
        string,
      ];
      expect([restaurantId, actorId, action]).toEqual([
        REST,
        ACTOR,
        'resource.create',
      ]);
    });
  });

  describe('update', () => {
    beforeEach(() => {
      prisma.resource.findFirst.mockResolvedValue(room());
    });

    it('changes only what was sent', async () => {
      await svc.update(REST, ACTOR, 'res-1', { sortOrder: 3 });
      const [{ data }] = prisma.resource.update.mock.calls[0] as [
        { data: Record<string, unknown> },
      ];
      expect(data).toEqual({ sortOrder: 3 });
    });

    it('retires a resource without deleting it', async () => {
      const updated = await svc.update(REST, ACTOR, 'res-1', {
        status: 'inactive',
      });
      expect(updated.status).toBe('inactive');
      expect(prisma.resource.delete).not.toHaveBeenCalled();
    });

    it('clears notes when sent empty', async () => {
      await svc.update(REST, ACTOR, 'res-1', { notes: '' });
      const [{ data }] = prisma.resource.update.mock.calls[0] as [
        { data: Record<string, unknown> },
      ];
      expect(data.notes).toBeNull();
    });
  });

  describe('remove', () => {
    beforeEach(() => {
      prisma.resource.findFirst.mockResolvedValue(room());
    });

    it('deletes one that has never been used', async () => {
      await svc.remove(REST, ACTOR, 'res-1');
      expect(prisma.resource.delete).toHaveBeenCalledWith({
        where: { id: 'res-1' },
      });
    });

    it('refuses to delete one with history', async () => {
      // `appointments.resource_id` is ON DELETE SET NULL, so deleting would
      // quietly erase where every past treatment happened — and release those
      // rows from the overlap constraint, which is the opposite of the point.
      prisma.appointment.count.mockResolvedValue(4);
      await expect(svc.remove(REST, ACTOR, 'res-1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.resource.delete).not.toHaveBeenCalled();
    });

    it('says how many, and what to do instead', async () => {
      prisma.appointment.count.mockResolvedValue(4);
      await expect(svc.remove(REST, ACTOR, 'res-1')).rejects.toThrow(
        /4 appointments.*inactive/,
      );
    });

    it('counts only this business’s appointments', async () => {
      await svc.remove(REST, ACTOR, 'res-1');
      expect(prisma.appointment.count).toHaveBeenCalledWith({
        where: { restaurantId: REST, resourceId: 'res-1' },
      });
    });
  });
});
