/**
 * The offline sync endpoint on the in-memory money db (OFF-03a): the real
 * SyncService, OrderService and PaymentService (transactions, row locks,
 * pricing, payment state, idempotency), real Ed25519 capture signatures, and
 * the sync tables (`sync_commands`, `device_sync_state`, failures, grants,
 * the price book) rolled back with each transaction like the money tables.
 *
 * The spec that uses it must stub the same sibling services and barrels as
 * `order-money.spec.ts` (jest.mock is hoisted per spec file).
 */
// BND-2: the sync service imports the order, payment and prisma barrels, which
// load whole modules (controllers, guards, the decorators specs stub). Map
// them to their classes, through the registry so a spec's own stubs apply.
jest.mock('src/modules/order', () => ({
  OrderService: require('src/modules/order/order.service').OrderService,
}));
jest.mock('src/modules/payment', () => ({
  PaymentService: require('src/modules/payment/payment.service').PaymentService,
}));
jest.mock('src/modules/prisma', () => ({
  PrismaService: require('src/modules/prisma/prisma.service').PrismaService,
}));
import { AsyncLocalStorage } from 'async_hooks';
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'crypto';
import { Prisma } from '@prisma/client';
import {
  defaultOfflineSettingsFor,
  offlineCapsFor,
  offlineCommandSigningInput,
  offlineGrantLimitsOf,
  type OfflineApproval,
  type OfflineCommand,
  type OfflineCommandKind,
  type OfflineGrantClaims,
  type OfflineGrantRole,
} from '@ocopus/domain';
import { OrderService } from 'src/modules/order/order.service';
import { PaymentService } from 'src/modules/payment/payment.service';
import { SyncService } from 'src/modules/sync/sync.service';
import { priceBookOf } from 'src/lib/sync/price-book';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import { createFakeMoneyDb, type FakeMoneyDb } from './fake-money-db';
import {
  isCatalogRead,
  scopedBusinessId,
  staleCatalogRow,
} from './fake-catalog-raw';
import { orderServiceWithPacks } from './order-packs';

type Row = Record<string, any>;

export const BIZ = 'r-1';
export const OTHER_BIZ = 'r-2';
export const DEVICE = 'dev-1';

export const USERS: Record<string, { name: string; role: OfflineGrantRole }> = {
  'u-staff': { name: 'Asha', role: 'staff' as OfflineGrantRole },
  'u-mgr': { name: 'Meera', role: 'manager' as OfflineGrantRole },
  'u-staff2': { name: 'Ravi', role: 'staff' as OfflineGrantRole },
};

export interface MenuItem {
  id: string;
  name: string;
  price: number;
  isAvailable?: boolean;
  categoryId?: string;
  requiresKitchen?: boolean | null;
}

const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));

const sameish = (a: unknown, b: unknown) =>
  a instanceof Date && b instanceof Date
    ? a.getTime() === b.getTime()
    : a === b;

function matchWhere(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v === undefined) return true;
    if (
      v &&
      typeof v === 'object' &&
      !(v instanceof Date) &&
      !Array.isArray(v)
    ) {
      return Object.entries(v).every(([op, x]) => {
        const a = row[k];
        switch (op) {
          case 'in':
            return (x as unknown[]).includes(a);
          case 'gt':
            return (
              a != null &&
              (a instanceof Date
                ? a.getTime() > (x as Date).getTime()
                : a > (x as number))
            );
          case 'gte':
            return (
              a != null &&
              (a instanceof Date
                ? a.getTime() >= (x as Date).getTime()
                : a >= (x as number))
            );
          case 'lt':
            return (
              a != null &&
              (a instanceof Date
                ? a.getTime() < (x as Date).getTime()
                : a < (x as number))
            );
          case 'lte':
            return (
              a != null &&
              (a instanceof Date
                ? a.getTime() <= (x as Date).getTime()
                : a <= (x as number))
            );
          case 'not':
            return !sameish(a, x);
          default:
            return false;
        }
      });
    }
    if (v === null) return row[k] == null;
    return sameish(row[k], v);
  });
}

const unique = (what: string) =>
  new Prisma.PrismaClientKnownRequestError(
    `Unique constraint failed on ${what}`,
    {
      code: 'P2002',
      clientVersion: 'fake',
    },
  );

export interface SideTables {
  syncCommands: Row[];
  deviceSyncState: Row[];
  syncFailures: Row[];
  offlineGrants: Row[];
  businessUsers: Row[];
  devices: Row[];
  menuRevisions: Row[];
  taxHistory: Row[];
  /** LAN-01: Better Auth sessions (device + user), for relayed online commands. */
  sessions: Row[];
}

export interface SyncEnv {
  db: FakeMoneyDb;
  side: SideTables;
  sync: SyncService;
  orders: OrderService;
  payments: PaymentService;
  /** OFF-07: what the sync path emitted (owner alerts, E9). */
  events: { emit: jest.Mock };
  menu: {
    items: MenuItem[];
    categories: Row[];
    modifierGroups: Row[];
    revision: number;
  };
  /** Publish a menu change: new revision + price book row (as saveMenuData does). */
  publishMenu(mutate: (items: MenuItem[]) => void, at?: Date): number;
  outOfStock: Set<string>;
  grant: { id: string; claims: OfflineGrantClaims };
  /** Mint, sign and chain the next command on the device. */
  cmd(
    kind: OfflineCommandKind,
    payload: Record<string, unknown>,
    opts?: CmdOpts,
  ): OfflineCommand;
  /** Sign a command as built (for tampering tests). */
  resign(command: OfflineCommand): OfflineCommand;
  send(
    commands: unknown[],
    as?: {
      userId?: string;
      role?: string;
      device?: Row | null;
      deviceSession?: string;
      /** LAN-01: the batch's `via` (the relaying hub's device id). */
      via?: string;
    },
  ): ReturnType<SyncService['syncCommands']>;
  /** Device seq state (to fork chains in tests). */
  seqState: { seq: number; prevHash: string };
  /** Fail the next N transactions with a server error (poison / chaos). */
  failNextTransactions(n: number): void;
  newId(): string;
}

export interface CmdOpts {
  actor?: string;
  grantId?: string;
  capturedAt?: Date;
  dependsOn?: string[];
  approval?: OfflineApproval;
  menuRevision?: number;
  id?: string;
}

let idCounter = 0;
/** A UUID-shaped id that sorts by creation (UUIDv7-like enough for tests). */
export function testUuid(): string {
  idCounter += 1;
  const hex = (
    Date.now().toString(16) + idCounter.toString(16).padStart(8, '0')
  )
    .padStart(20, '0')
    .slice(-20);
  const rnd = createHash('sha256')
    .update(`${idCounter}:${Math.random()}`)
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-8${rnd.slice(0, 3)}-${rnd.slice(3, 15)}`;
}

export function createSyncEnv(
  opts: {
    menuItems?: MenuItem[];
    tables?: Row[];
    now?: Date;
    /** Drawer sessions; default: one open since yesterday. */
    drawers?: Row[];
    /**
     * Register this device key instead of the env's own Ed25519 one (the
     * client outbox fuzz signs with a WebCrypto P-256 key, as the apps do).
     */
    deviceKey?: { publicKey: string; keyAlgorithm: 'p256' | 'ed25519' };
    /**
     * Sign each command's signing input with this instead of the env's
     * Ed25519 key (NAT-12: a P-256 key in the Android Keystore's formats).
     */
    signer?: (input: string) => string;
    /**
     * OFF-05a: GST invoicing on (prefix INV, FY from April, Asia/Kolkata):
     * the payment that settles an order takes a number from the real
     * allocator (`assignInvoiceNumberInTx`) in its own transaction.
     */
    invoicing?: boolean;
    /** LAN-01: the offline grant keyring (signs relayed batches' receipts). */
    keyring?: unknown;
  } = {},
): SyncEnv {
  const now = opts.now ?? new Date();
  const db = createFakeMoneyDb({
    orders: [],
    tables: opts.tables ?? [],
    cashDrawerSessions: opts.drawers ?? [
      {
        id: 'drawer-1',
        businessId: BIZ,
        status: 'open',
        openedAt: new Date(now.getTime() - 86_400_000),
      },
    ],
    restaurants: [
      {
        id: BIZ,
        currency: 'INR',
        settings: {
          taxRate: '5',
          ...(opts.invoicing && {
            // Tax at the same 5% the flat rate charges: createOrder reads
            // these off the row (perf PR 2), so they must agree with what
            // the specs price (80 + 5% = 84).
            tax: {
              enabled: true,
              regime: 'custom',
              defaultTaxRate: 5,
              invoicePrefix: 'INV',
              financialYearStart: 4,
            },
          }),
        },
        enabledFeatures: ['tables'],
        timezone: 'Asia/Kolkata',
        type: 'restaurant',
      },
      { id: OTHER_BIZ, currency: 'INR', settings: {}, enabledFeatures: [] },
    ],
  });
  const client: any = db.client;

  // ── Device key and grant ──────────────────────────────────────────────
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = (publicKey as KeyObject)
    .export({ type: 'spki', format: 'der' })
    .toString('base64');
  const settings = defaultOfflineSettingsFor('INR');
  const iat = Math.floor(now.getTime() / 1000) - 3600;
  const grantId = testUuid();
  const claims: OfflineGrantClaims = {
    iss: 'luna',
    typ: 'offline-grant+v1',
    jti: grantId,
    sub: DEVICE,
    bid: BIZ,
    iat,
    nbf: iat,
    exp: iat + settings.windowHours * 3600,
    srv: new Date(iat * 1000).toISOString(),
    deviceCode: 'A1',
    tz: 'Asia/Kolkata',
    fyStart: 4,
    menuRevision: 1,
    taxVersion: 0,
    staff: Object.entries(USERS).map(([uid, u]) => ({
      uid,
      name: u.name,
      role: u.role,
      caps: offlineCapsFor(u.role, settings)!,
    })),
    device: { mode: 'counter' },
    limits: offlineGrantLimitsOf(settings, 'INR'),
  };

  const side: SideTables = {
    syncCommands: [],
    deviceSyncState: [],
    syncFailures: [],
    offlineGrants: [
      {
        id: grantId,
        businessId: BIZ,
        deviceId: DEVICE,
        issuedTo: 'u-staff',
        kid: 'k1',
        issuedAt: new Date(iat * 1000),
        expiresAt: new Date(claims.exp * 1000),
        claims,
      },
    ],
    businessUsers: Object.entries(USERS).map(([userId, u], i) => ({
      id: `bu-${i}`,
      businessId: BIZ,
      userId,
      role: u.role,
      status: 'active',
      deactivatedAt: null,
    })),
    devices: [
      {
        id: DEVICE,
        businessId: BIZ,
        kind: 'shared',
        mode: 'counter',
        publicKey: opts.deviceKey?.publicKey ?? spki,
        keyAlgorithm: opts.deviceKey?.keyAlgorithm ?? 'ed25519',
        revokedAt: null,
      },
    ],
    menuRevisions: [],
    taxHistory: [],
    sessions: [],
  };

  // ── Menu and price book ───────────────────────────────────────────────
  const menu = {
    items: clone(
      opts.menuItems ?? [
        {
          id: 'm-tea',
          name: 'Tea',
          price: 20,
          isAvailable: true,
          categoryId: 'c-1',
        },
        {
          id: 'm-dosa',
          name: 'Dosa',
          price: 80,
          isAvailable: true,
          categoryId: 'c-1',
        },
        {
          id: 'm-water',
          name: 'Water',
          price: 15,
          isAvailable: true,
          categoryId: 'c-2',
          requiresKitchen: false,
        },
      ],
    ),
    categories: [
      { id: 'c-1', name: 'Kitchen', isActive: true },
      { id: 'c-2', name: 'Bar', isActive: true, requiresKitchen: false },
    ] as Row[],
    modifierGroups: [] as Row[],
    revision: 1,
  };
  side.menuRevisions.push({
    businessId: BIZ,
    revision: 1,
    publishedAt: new Date(iat * 1000 - 3600_000),
    pricing: priceBookOf(menu),
  });
  const publishMenu = (
    mutate: (items: MenuItem[]) => void,
    at = new Date(),
  ) => {
    mutate(menu.items);
    menu.revision += 1;
    side.menuRevisions.push({
      businessId: BIZ,
      revision: menu.revision,
      publishedAt: at,
      pricing: priceBookOf(clone(menu)),
    });
    return menu.revision;
  };

  // ── Extra Prisma surface ──────────────────────────────────────────────
  const outOfStock = new Set<string>();
  let failNext = 0;
  const origTx = client.$transaction.bind(client);
  // Transactions run one at a time, as Postgres would serialise two that
  // touch the same rows (the unique command id, the order's row lock). The
  // in-memory store has no isolation: two interleaved transactions would see
  // each other's uncommitted writes and one's rollback would erase the
  // other's, so concurrency specs (the hub/direct race) depended on how many
  // awaits each path happened to take. A transaction opened inside another
  // joins it.
  let txTail: Promise<void> = Promise.resolve();
  const inTx = new AsyncLocalStorage<true>();
  const serialised = <T>(run: () => Promise<T>): Promise<T> => {
    if (inTx.getStore()) return run();
    const prev = txTail;
    let release!: () => void;
    txTail = new Promise<void>((r) => (release = r));
    return prev.then(() => inTx.run(true, run)).finally(() => release());
  };
  client.$transaction = (cb: (tx: unknown) => Promise<unknown>) =>
    serialised(() => runTx(cb));
  const runTx = async (cb: (tx: unknown) => Promise<unknown>) => {
    const snap = clone(side);
    try {
      return await origTx(async (tx: unknown) => {
        if (failNext > 0) {
          failNext -= 1;
          throw new Error('chaos: connection reset');
        }
        return cb(tx);
      });
    } catch (error) {
      Object.assign(side, snap);
      throw error;
    }
  };
  const origExec = client.$executeRaw;
  client.$executeRaw = (first: any, ...values: any[]) => {
    const text: string = Array.isArray(first)
      ? first.join('?')
      : (first?.text ?? '');
    const vals: any[] = Array.isArray(first) ? values : (first?.values ?? []);
    if (text.includes('"offline_flags"')) {
      const [flags, orderId, businessId] = vals;
      const row = db.orders.find(
        (o) => o.id === orderId && o.businessId === businessId,
      );
      if (row) {
        row.offlineFlags = [
          ...new Set([...(row.offlineFlags ?? []), ...flags]),
        ].sort();
      }
      return Promise.resolve(row ? 1 : 0);
    }
    if (text.includes('"device_sync_state"')) {
      const [deviceId, businessId, seq, hash, broken] = vals;
      // OFF-04b: the personal-device upsert has no per-business guard.
      const deviceWide = !text.includes(
        'WHERE "device_sync_state"."business_id"',
      );
      const row = side.deviceSyncState.find((r) => r.deviceId === deviceId);
      if (!row) {
        side.deviceSyncState.push({
          deviceId,
          businessId,
          lastSeq: seq,
          lastHash: hash,
          chainBrokenAt: broken ? new Date() : null,
        });
      } else if (deviceWide || row.businessId === businessId) {
        if (seq > row.lastSeq) {
          row.lastSeq = seq;
          row.lastHash = hash;
          if (deviceWide) row.businessId = businessId;
        }
        if (broken && !row.chainBrokenAt) row.chainBrokenAt = new Date();
      }
      return Promise.resolve(1);
    }
    return origExec(first, ...values);
  };
  // CAT-6: a catalog read statement (stock consumption's pricing menu)
  // answers from the env's menu as the reader answers stale rows (the
  // compat copy); anything else is the xmin probe.
  client.$queryRaw = (q: unknown) =>
    Promise.resolve(
      isCatalogRead(q)
        ? staleCatalogRow(
            scopedBusinessId(q) === BIZ
              ? { categories: clone(menu), revision: menu.revision }
              : null,
          )
        : [{ xmin: '100' }],
    );

  const origOrderCreate = client.order.create;
  void origOrderCreate;
  let orderSeq = 0;
  client.order.create = ({ data }: { data: Row }) => {
    const id = data.id ?? `o-srv-${++orderSeq}`;
    if (db.orders.some((o) => o.id === id)) throw unique('(id)');
    if (
      data.trackingToken &&
      db.orders.some((o) => o.trackingToken === data.trackingToken)
    ) {
      throw unique('(tracking_token)');
    }
    if (
      data.idempotencyKey &&
      db.orders.some(
        (o) =>
          o.businessId === data.businessId &&
          o.idempotencyKey === data.idempotencyKey,
      )
    ) {
      throw unique('(business_id, idempotency_key)');
    }
    const row = {
      offlineFlags: [],
      mergedIntoOrderId: null,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
      id,
    };
    db.orders.push(row);
    return Promise.resolve(clone(row));
  };
  client.order.findUnique = ({ where }: { where: Row }) => {
    if (where.id)
      return Promise.resolve(
        clone(db.orders.find((o) => o.id === where.id) ?? null),
      );
    if (where.trackingToken)
      return Promise.resolve(
        clone(
          db.orders.find((o) => o.trackingToken === where.trackingToken) ??
            null,
        ),
      );
    const k = where.businessId_idempotencyKey;
    return Promise.resolve(
      clone(
        db.orders.find(
          (o) =>
            o.businessId === k.businessId &&
            o.idempotencyKey === k.idempotencyKey,
        ) ?? null,
      ),
    );
  };
  client.order.count = ({ where }: { where: Row }) =>
    Promise.resolve(db.orders.filter((o) => matchWhere(o, where)).length);
  client.payment.findUnique = ({ where }: { where: Row }) =>
    Promise.resolve(clone(db.payments.find((p) => p.id === where.id) ?? null));
  const origPaymentCreate = client.payment.create;
  client.payment.create = (args: { data: Row }) => {
    if (args.data.id && db.payments.some((p) => p.id === args.data.id)) {
      throw unique('(id)');
    }
    return origPaymentCreate(args).then((row: Row) => {
      if (args.data.id) {
        const stored = db.payments.find((p) => p.id === row.id);
        if (stored) stored.id = args.data.id;
        row.id = args.data.id;
      }
      return row;
    });
  };
  client.table.findFirst = ({ where }: { where: Row }) =>
    Promise.resolve(clone(db.tables.find((t) => matchWhere(t, where)) ?? null));
  client.customer = { findFirst: jest.fn().mockResolvedValue(null) };
  client.orderItem = { createMany: jest.fn().mockResolvedValue({ count: 0 }) };
  client.outboxEvent = { create: jest.fn().mockResolvedValue({}) };
  client.staffCommission = { createMany: jest.fn() };
  client.stockTransaction = {
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  };

  client.businessUser = {
    findMany: () => Promise.resolve([]),
    findFirst: ({ where }: { where: Row }) =>
      Promise.resolve(
        clone(side.businessUsers.find((r) => matchWhere(r, where)) ?? null),
      ),
  };
  client.device = {
    findFirst: ({ where }: { where: Row }) =>
      Promise.resolve(
        clone(side.devices.find((r) => matchWhere(r, where)) ?? null),
      ),
  };
  client.session = {
    findFirst: ({ where }: { where: Row }) =>
      Promise.resolve(
        clone(side.sessions.find((r) => matchWhere(r, where)) ?? null),
      ),
  };
  client.offlineGrant = {
    findFirst: ({ where }: { where: Row }) =>
      Promise.resolve(
        clone(side.offlineGrants.find((r) => matchWhere(r, where)) ?? null),
      ),
  };
  client.menuRevision = {
    findUnique: ({ where }: { where: Row }) => {
      const k = where.businessId_revision;
      return Promise.resolve(
        clone(
          side.menuRevisions.find(
            (r) => r.businessId === k.businessId && r.revision === k.revision,
          ) ?? null,
        ),
      );
    },
    findFirst: ({ where }: { where: Row }) =>
      Promise.resolve(
        clone(
          side.menuRevisions
            .filter((r) => matchWhere(r, where))
            .sort((a, b) => a.revision - b.revision)[0] ?? null,
        ),
      ),
  };
  client.taxSettingsHistory = {
    findFirst: ({ where, orderBy }: { where: Row; orderBy?: Row }) => {
      const rows = side.taxHistory
        .filter((r) => matchWhere(r, where))
        .sort((a, b) => a.effectiveAt.getTime() - b.effectiveAt.getTime());
      return Promise.resolve(
        clone(
          (orderBy?.effectiveAt === 'desc' ? rows[rows.length - 1] : rows[0]) ??
            null,
        ),
      );
    },
  };
  client.deviceSyncState = {
    findFirst: ({ where }: { where: Row }) =>
      Promise.resolve(
        clone(side.deviceSyncState.find((r) => matchWhere(r, where)) ?? null),
      ),
  };
  const syncKey = (w: Row) => w.businessId_commandId;
  client.syncCommand = {
    findUnique: ({ where }: { where: Row }) => {
      const k = syncKey(where);
      return Promise.resolve(
        clone(
          side.syncCommands.find(
            (r) => r.businessId === k.businessId && r.commandId === k.commandId,
          ) ?? null,
        ),
      );
    },
    findFirst: ({ where }: { where: Row }) =>
      Promise.resolve(
        clone(side.syncCommands.find((r) => matchWhere(r, where)) ?? null),
      ),
    findMany: ({ where }: { where: Row }) =>
      Promise.resolve(
        clone(side.syncCommands.filter((r) => matchWhere(r, where))),
      ),
    create: ({ data }: { data: Row }) => {
      if (
        side.syncCommands.some(
          (r) =>
            r.businessId === data.businessId && r.commandId === data.commandId,
        )
      ) {
        throw unique('(business_id, command_id)');
      }
      const row = {
        appliedAt: new Date(),
        code: null,
        capBucket: null,
        capAmount: null,
        ...data,
      };
      side.syncCommands.push(row);
      return Promise.resolve(clone(row));
    },
    aggregate: ({ where }: { where: Row }) => {
      const sum = side.syncCommands
        .filter((r) => matchWhere(r, where))
        .reduce((s, r) => s + Number(r.capAmount ?? 0), 0);
      return Promise.resolve({ _sum: { capAmount: sum } });
    },
  };
  client.syncCommandFailure = {
    upsert: ({ where, create }: { where: Row; create: Row }) => {
      const k = where.businessId_commandId;
      let row = side.syncFailures.find(
        (r) => r.businessId === k.businessId && r.commandId === k.commandId,
      );
      if (row) row.attempts += 1;
      else {
        row = { attempts: 1, ...create };
        side.syncFailures.push(row);
      }
      return Promise.resolve({ attempts: row.attempts });
    },
    deleteMany: ({ where }: { where: Row }) => {
      const before = side.syncFailures.length;
      side.syncFailures = side.syncFailures.filter(
        (r) => !matchWhere(r, where),
      );
      return Promise.resolve({ count: before - side.syncFailures.length });
    },
  };

  // ── Services ──────────────────────────────────────────────────────────
  const inventory = {
    reconcile: jest
      .fn()
      .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
    checkLines: jest.fn(async (_b: string, _c: string, lines: Row[]) => {
      const overridden: number[] = [];
      for (const l of lines) {
        if (!outOfStock.has(l.menuItemId)) continue;
        if (!l.stockOverride) {
          const err: any = new Error('out');
          err.status = 409;
          throw err;
        }
        overridden.push(l.lineIndex);
      }
      return { overridden };
    }),
  };
  const payments = new PaymentService(
    client,
    (opts.invoicing
      ? {
          generateInvoiceNumberInTx: (tx: never, businessId: string) =>
            assignInvoiceNumberInTx(tx, businessId),
        }
      : {}) as never,
    {
      recordTransaction: jest.fn().mockResolvedValue(true),
      hasOpenSession: jest.fn().mockResolvedValue(true),
      usesDrawers: jest.fn().mockResolvedValue(true),
      hasDrawerHistory: jest.fn().mockResolvedValue(true),
      // OFF-06: the session open when the cash was taken (an in-memory
      // twin of CashDrawerService.recordOfflineCash over the fake sessions).
      recordOfflineCash: jest.fn(async (_b: string, txn: Row, at: Date) => {
        const s = [...db.cashDrawerSessions]
          .filter(
            (d: Row) =>
              d.businessId === BIZ &&
              new Date(d.openedAt).getTime() <= at.getTime() &&
              (d.status === 'open' ||
                (d.closedAt && new Date(d.closedAt).getTime() > at.getTime())),
          )
          .sort(
            (a: Row, b: Row) =>
              new Date(b.openedAt).getTime() - new Date(a.openedAt).getTime(),
          )[0];
        if (!s) return { outcome: 'none' };
        s.cashIn = [
          ...(s.cashIn ?? []),
          s.status === 'open' ? txn : { ...txn, late: true },
        ];
        return {
          outcome: s.status === 'open' ? 'open' : 'late',
          sessionId: s.id,
        };
      }),
    } as never,
  );
  const orders = orderServiceWithPacks(
    client,
    {
      emitOrderUpdated: jest.fn(),
      emitItemStatusChanged: jest.fn(),
      emitOrderCreated: jest.fn(),
    } as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    {
      seatReservationForTable: jest.fn().mockResolvedValue(undefined),
    } as never,
    {
      earnOnCompletionTx: jest.fn().mockResolvedValue(undefined),
      releaseRedemptionTx: jest.fn().mockResolvedValue(0),
    } as never,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    inventory as never,
    {
      getPricingMenu(
        this: { getMenu: (b: string) => unknown },
        b: string,
      ): unknown {
        return this.getMenu(b);
      },
      getMenu: jest.fn(async () => clone(menu)),
    } as never,
    { emit: jest.fn() } as never,
    {} as never,
    undefined,
    // ORD-3: the instant sale port, as PaymentModule provides it.
    payments,
  );
  // Read committed, coarsely: a statement outside any transaction waits for
  // the transactions in flight to finish, so it never sees (or acts on) a
  // write that may still roll back. Postgres gives the race specs this for
  // free; the in-memory store needs it spelt out.
  const settled = <A extends unknown[], R>(fn: (...a: A) => R) =>
    function (this: unknown, ...a: A) {
      if (inTx.getStore()) return fn.apply(this, a);
      return txTail.then(() => fn.apply(this, a));
    };
  for (const [key, value] of Object.entries(client)) {
    if (key === '$transaction') continue;
    if (typeof value === 'function') {
      client[key] = settled(value as (...a: unknown[]) => unknown);
    } else if (value && typeof value === 'object') {
      for (const [op, fn] of Object.entries(value as Row)) {
        if (typeof fn === 'function') {
          (value as Row)[op] = settled(fn as (...a: unknown[]) => unknown);
        }
      }
    }
  }

  // OFF-07: the in-process events the sync path emits (owner alerts).
  const events = { emit: jest.fn() };
  const sync = new SyncService(
    client,
    orders,
    payments,
    events as never,
    opts.keyring as never,
  );

  // ── Commands ──────────────────────────────────────────────────────────
  const seqState = { seq: 0, prevHash: '' };
  const signWith = (unsigned: Omit<OfflineCommand, 'sig'>): OfflineCommand => {
    const input = offlineCommandSigningInput(unsigned);
    const sig = opts.signer
      ? opts.signer(input)
      : sign(null, Buffer.from(input, 'utf8'), privateKey).toString(
          'base64url',
        );
    return { ...unsigned, sig } as OfflineCommand;
  };
  const cmd: SyncEnv['cmd'] = (kind, payload, o = {}) => {
    seqState.seq += 1;
    const unsigned: Omit<OfflineCommand, 'sig'> = {
      v: 1,
      id: o.id ?? testUuid(),
      businessId: BIZ,
      deviceId: DEVICE,
      seq: seqState.seq,
      prevHash: seqState.prevHash,
      actorUserId: o.actor ?? 'u-staff',
      capturedAt: (o.capturedAt ?? new Date()).toISOString(),
      clock: { skewMs: 0, highWater: new Date().toISOString() },
      grantId: o.grantId ?? grantId,
      menuRevision: o.menuRevision ?? menu.revision,
      kind,
      dependsOn: o.dependsOn ?? [],
      payload,
      ...(o.approval && { approval: o.approval }),
    };
    const signed = signWith(unsigned);
    seqState.prevHash = createHash('sha256')
      .update(offlineCommandSigningInput(unsigned), 'utf8')
      .digest('hex');
    return signed;
  };
  const resign = (command: OfflineCommand) => {
    const { sig: _sig, ...rest } = command;
    return signWith(rest);
  };
  const send: SyncEnv['send'] = (commands, as = {}) => {
    const userId = as.userId ?? 'u-staff';
    const device =
      as.device === undefined
        ? {
            id: DEVICE,
            businessId: BIZ,
            userId: null,
            kind: 'shared',
            mode: 'counter',
          }
        : as.device;
    return sync.syncCommands(
      BIZ,
      { commands, ...(as.via !== undefined && { via: as.via }) },
      {
        user: { id: userId, name: USERS[userId]?.name ?? 'X' },
        session: { deviceId: as.deviceSession ?? DEVICE },
      } as never,
      device as never,
      { role: as.role ?? USERS[userId]?.role ?? 'staff' },
    );
  };

  return {
    db,
    side,
    sync,
    orders,
    payments,
    events,
    menu,
    publishMenu,
    outOfStock,
    grant: { id: grantId, claims },
    cmd,
    resign,
    send,
    seqState,
    failNextTransactions: (n) => {
      failNext = n;
    },
    newId: testUuid,
  };
}

/** Payload helpers. */
export const line = (menuItemId: string, name: string, quantity = 1) => ({
  menuItemId,
  name,
  quantity,
  basePrice: 0,
});
