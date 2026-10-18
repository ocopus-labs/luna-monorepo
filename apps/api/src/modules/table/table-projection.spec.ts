/*
 * Reading a handler off a controller prototype to look up its metadata is
 * exactly what `unbound-method` flags. Nothing is called with a lost `this`.
 */
/* eslint-disable @typescript-eslint/unbound-method */
// `src/lib/common` re-exports ESM-only better-auth packages; same stubs as
// `table.service.spec.ts`.
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { Reflector } from '@nestjs/core';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { TableController } from './table.controller';
import { FloorPlanController } from '../floor-plan/floor-plan.controller';
import { QrController } from '../qr/qr.controller';

/**
 * Table rows on the staff routes (read-layer part B follow-up): no role ever
 * gets `qrToken`, the stored QR image, the session's QR PIN or the device
 * HMACs that passed it. The QR link (`qrCode.url`, which carries the token)
 * is for MANAGER+ only, the roles that generate, rotate and print codes.
 */

const SECRET = /qr_secret_token|qrToken|data:image|4821|qrPin|hmac-1/;

const row = () => ({
  id: 't-1',
  restaurantId: 'r-1',
  tableNumber: '4',
  displayName: 'Window 4',
  capacity: 4,
  position: { x: 10, y: 20, section: 'Main' },
  shape: 'square',
  dimensions: null,
  status: 'occupied',
  areaId: 'a-1',
  rotation: 0,
  seatLayout: null,
  qrToken: 'qr_secret_token',
  qrCode: {
    url: 'https://app.example.in/order/cafe/4?t=qr_secret_token',
    dataUrl: 'data:image/png;base64,AAAA',
    generatedAt: '2026-10-01T00:00:00.000Z',
  },
  currentSession: {
    orderId: 'o-1',
    orderNumber: 'ORD-1',
    startedAt: '2026-10-14T10:00:00.000Z',
    source: 'order',
    currentTotal: 640,
    itemCount: 3,
    qrPin: '4821',
    qrPinDevices: ['hmac-1'],
  },
  qrPausedAt: null,
  callsMutedUntil: null,
  settings: { isReservable: true },
  maintenanceLog: [{ action: 'cleaned', performedAt: '2026-10-10' }],
  createdAt: new Date(0),
  updatedAt: new Date(0),
  reservations: [],
});

const member = (role: string) => ({ role, permissions: [] });
const session = { user: { id: 'u-1', name: 'Asha' } } as never;
/** Request bodies: the service is mocked, so their content is irrelevant. */
const dto = {} as never;

function tableController() {
  const service = {
    findAll: jest.fn().mockResolvedValue([row()]),
    findByStatus: jest.fn().mockResolvedValue([row()]),
    findByIdOrFail: jest.fn().mockResolvedValue(row()),
    findByTableNumber: jest.fn().mockResolvedValue(row()),
    create: jest.fn().mockResolvedValue(row()),
    bulkCreate: jest.fn().mockResolvedValue([row()]),
    update: jest.fn().mockResolvedValue(row()),
    updateStatus: jest.fn().mockResolvedValue(row()),
    startSession: jest.fn().mockResolvedValue(row()),
    endSession: jest.fn().mockResolvedValue(row()),
    addMaintenanceLog: jest.fn().mockResolvedValue(row()),
    resumeQrOrdering: jest.fn().mockResolvedValue(row()),
  };
  return new TableController(service as never);
}

/** Every table-returning handler on `…/tables`, called as `role`. */
async function everyTableResponse(role: string): Promise<unknown[]> {
  const c = tableController();
  const m = member(role);
  return Promise.all([
    c.findAll('r-1', m, undefined, session),
    c.findAll('r-1', m, 'occupied', session),
    c.findById('r-1', m, 't-1', session),
    c.findByTableNumber('r-1', m, '4', session),
    c.create('r-1', m, dto, session, {}),
    c.bulkCreate('r-1', m, dto, session),
    c.update('r-1', m, 't-1', dto, session, {}),
    c.updateStatus('r-1', m, 't-1', dto, session, {}),
    c.startSession('r-1', m, 't-1', dto, session),
    c.endSession('r-1', m, 't-1', dto, session),
    c.addMaintenanceLog('r-1', m, 't-1', dto, session),
    c.resumeQr('r-1', m, 't-1', session),
  ]);
}

describe('table responses by role', () => {
  it.each(['staff', 'accountant'])(
    '%s gets no QR token, QR link, session PIN or device HMACs',
    async (role) => {
      const responses = await everyTableResponse(role);
      for (const r of responses) {
        const json = JSON.stringify(r);
        expect(json).not.toMatch(SECRET);
        expect(json).not.toContain('qrCode');
        expect(json).not.toContain('order/cafe/4');
      }
      // What the floor needs survives.
      const { tables } = responses[0] as { tables: Record<string, unknown>[] };
      expect(tables[0]).toMatchObject({
        id: 't-1',
        tableNumber: '4',
        displayName: 'Window 4',
        status: 'occupied',
        position: { x: 10, y: 20, section: 'Main' },
        currentSession: { orderId: 'o-1', currentTotal: 640, itemCount: 3 },
      });
    },
  );

  it.each(['manager', 'restaurant_owner', 'franchise_owner', 'super_admin'])(
    '%s gets the QR link for printing, never the token column, image or PIN',
    async (role) => {
      const responses = await everyTableResponse(role);
      for (const r of responses) {
        const body = r as {
          table?: Record<string, unknown>;
          tables?: Record<string, unknown>[];
        };
        const t = body.table ?? body.tables?.[0];
        expect(t.qrCode).toEqual({
          url: 'https://app.example.in/order/cafe/4?t=qr_secret_token',
          generatedAt: '2026-10-01T00:00:00.000Z',
        });
        expect(t).not.toHaveProperty('qrToken');
        expect(JSON.stringify(t)).not.toMatch(/data:image|4821|qrPin|hmac-1/);
      }
    },
  );
});

describe('floor-plan responses by role', () => {
  const area = () => ({
    id: 'a-1',
    name: 'Main',
    tables: [{ ...row(), dimensions: { width: 80, height: 80 } }],
    fixtures: [],
  });

  function floorController() {
    const service = {
      listAreas: jest.fn().mockResolvedValue({
        areas: [area()],
        unassignedTables: [row()],
      }),
      getArea: jest.fn().mockResolvedValue(area()),
      createArea: jest.fn().mockResolvedValue(area()),
      updateArea: jest.fn().mockResolvedValue(area()),
      saveLayout: jest.fn().mockResolvedValue(area()),
    };
    return new FloorPlanController(service as never);
  }

  it.each(['staff', 'accountant'])(
    '%s gets floor tables without QR secrets',
    async (role) => {
      const c = floorController();
      const m = member(role);
      const responses = await Promise.all([
        c.list('r-1', m),
        c.get('r-1', m, 'a-1'),
        c.create('r-1', m, dto, session),
        c.update('r-1', m, 'a-1', dto, session),
        c.saveLayout('r-1', m, 'a-1', dto, session),
      ]);
      for (const r of responses) {
        const json = JSON.stringify(r);
        expect(json).not.toMatch(SECRET);
        expect(json).not.toContain('qrCode');
      }
      const list = responses[0];
      expect(list.areas[0].tables[0]).toMatchObject({
        id: 't-1',
        dimensions: { width: 80, height: 80 },
      });
      expect(list.unassignedTables[0]).toMatchObject({ id: 't-1' });
    },
  );

  it('a manager keeps the QR link on the floor (QR dialog on the layout)', async () => {
    const list = await floorController().list('r-1', member('manager'));
    const qr = list.areas[0].tables[0].qrCode as { url?: string } | null;
    expect(qr?.url).toContain('?t=');
    expect(JSON.stringify(list)).not.toMatch(/data:image|4821|hmac-1/);
  });
});

describe('who may read a stored table QR code', () => {
  const reflector = new Reflector();
  it('GET …/qr/table/:tableId is MANAGER+, like generate and rotate', () => {
    const roles = (m: keyof QrController) =>
      reflector.getAllAndOverride<string[]>(BUSINESS_ROLES_KEY, [
        QrController.prototype[m],
        QrController,
      ]);
    const managerPlus = [
      USER_ROLES.SUPER_ADMIN,
      USER_ROLES.FRANCHISE_OWNER,
      USER_ROLES.RESTAURANT_OWNER,
      USER_ROLES.MANAGER,
    ];
    expect(roles('getTableQr')).toEqual(managerPlus);
    expect(roles('generateTableQr')).toEqual(managerPlus);
    expect(roles('getTableQr')).not.toContain(USER_ROLES.STAFF);
    expect(roles('getTableQr')).not.toContain(USER_ROLES.ACCOUNTANT);
  });

  it('the session PIN route stays open to STAFF, not ACCOUNTANT', () => {
    const roles = reflector.getAllAndOverride<string[]>(BUSINESS_ROLES_KEY, [
      TableController.prototype.getQrPin,
      TableController,
    ]);
    expect(roles).toContain(USER_ROLES.STAFF);
    expect(roles).not.toContain(USER_ROLES.ACCOUNTANT);
  });
});

describe('short links on table responses (PR D1)', () => {
  const env = {
    FRONTEND_URL: process.env.FRONTEND_URL,
    GUEST_ORIGIN: process.env.GUEST_ORIGIN,
  };
  afterEach(() => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function withCode() {
    const service = {
      findByIdOrFail: jest
        .fn()
        .mockResolvedValue({ ...row(), shortCode: 'K7Q2M9XD' }),
    };
    return new TableController(service as never);
  }

  it('MANAGER+ gets the short link on the guest origin as the QR link; the code is never a field', async () => {
    process.env.GUEST_ORIGIN = 'https://luna.menu';
    const res = (await withCode().findById(
      'r-1',
      member('manager'),
      't-1',
      session,
    )) as { table: Record<string, unknown> };
    expect(res.table.qrCode).toEqual({
      url: 'https://luna.menu/t/K7Q2M9XD',
      generatedAt: '2026-10-01T00:00:00.000Z',
    });
    expect(res.table).not.toHaveProperty('shortCode');
  });

  it('without GUEST_ORIGIN the short link is on the app origin', async () => {
    delete process.env.GUEST_ORIGIN;
    process.env.FRONTEND_URL = 'https://app.example.in';
    const res = (await withCode().findById(
      'r-1',
      member('restaurant_owner'),
      't-1',
      session,
    )) as unknown as { table: { qrCode: { url: string } } };
    expect(res.table.qrCode.url).toBe('https://app.example.in/t/K7Q2M9XD');
  });

  it.each(['staff', 'accountant'])(
    '%s never sees the short code or link',
    async (role) => {
      const res = await withCode().findById(
        'r-1',
        member(role),
        't-1',
        session,
      );
      const json = JSON.stringify(res);
      expect(json).not.toContain('K7Q2M9XD');
      expect(json).not.toContain('qrCode');
    },
  );
});
