import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { CatalogRepository } from 'src/modules/catalog/catalog.repository';
import { CatalogReader } from 'src/modules/catalog/catalog-reader';
import { OrderService } from 'src/modules/order/order.service';
import { PaymentService } from 'src/modules/payment/payment.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { TaxService } from 'src/modules/tax/tax.service';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import { OrderConsumptionService } from 'src/modules/inventory/order-consumption.service';
import { RefundRestockService } from 'src/modules/inventory/refund-restock.service';
import { CustomerOrderService } from 'src/modules/customer-order/customer-order.service';
import { TableService } from 'src/modules/table/table.service';
import { TableOrderLifecycle } from 'src/modules/table/table-order.lifecycle';
import { DeliveryOrderLifecycle } from 'src/modules/delivery/delivery-order.lifecycle';
import { OrderLifecycleHooks } from 'src/modules/order/order-lifecycle-hooks';
import { AuditLogService } from 'src/lib/common/services/audit-log.service';

/**
 * The real money-path services for the FND-0a golden nets, wired by hand
 * over one real PrismaService (pos_test), as the other real-DB e2e specs do.
 * Real: menu, order, payment, tax, cash drawer, inventory consumption and
 * restock, QR ordering, audit log, and (ORD-2) the table and delivery packs'
 * order hooks. Stubbed: everything that only fans out
 * after commit (socket gateway, event emitter, push) or talks to the outside
 * (Cloudinary, Dodo, plan usage counters, loyalty, printing).
 */
export interface GoldenServices {
  prisma: PrismaService;
  menu: MenuService;
  orders: OrderService;
  payments: PaymentService;
  drawers: CashDrawerService;
  tax: TaxService;
  stock: StockAvailabilityService;
  audit: AuditLogService;
  qr: CustomerOrderService;
  /** Every event the services emitted (name, payload), in order. */
  events: Array<[string, unknown]>;
}

/** A tiny in-memory stand-in for the Nest cache manager (get/set/del). */
export function memoryCache() {
  const m = new Map<string, unknown>();
  return {
    get: <T>(k: string) => Promise.resolve(m.get(k) as T | undefined),
    set: (k: string, v: unknown) => {
      m.set(k, v);
      return Promise.resolve(v);
    },
    del: (k: string) => {
      m.delete(k);
      return Promise.resolve(true);
    },
    clear: () => {
      m.clear();
      return Promise.resolve(true);
    },
  };
}

export function goldenServices(prisma: PrismaService): GoldenServices {
  const events: Array<[string, unknown]> = [];
  const emitter = {
    emit: (name: string, payload: unknown) => {
      events.push([name, payload]);
      return true;
    },
    emitAsync: (name: string, payload: unknown) => {
      events.push([name, payload]);
      return Promise.resolve([]);
    },
  };
  const gateway = {
    emitOrderUpdated: () => undefined,
    emitItemStatusChanged: () => undefined,
    emitOrderCreated: () => undefined,
    emitOrderCompleted: () => undefined,
  };
  const audit = new AuditLogService(prisma);
  const tax = new TaxService(prisma, emitter as never);
  const drawers = new CashDrawerService(prisma);
  const stock = new StockAvailabilityService(prisma);
  const consumption = new OrderConsumptionService(stock);
  const restock = new RefundRestockService(prisma, stock, emitter as never);
  const menu = new MenuService(
    prisma,
    {} as never, // Cloudinary: no images in these menus
    { saveLegacyIngredients: () => Promise.resolve(undefined) } as never,
    audit,
    emitter as never,
    new CatalogRepository(prisma),
    new CatalogReader(prisma),
  );
  const payments = new PaymentService(
    prisma,
    tax,
    drawers,
    undefined,
    undefined,
    emitter as never,
    restock,
  );
  const orders = new OrderService(
    prisma,
    gateway as never,
    { checkOrderLimit: () => Promise.resolve({ allowed: true }) } as never,
    // ORD-2: the real table and delivery packs' order hooks, as in the app.
    OrderLifecycleHooks.of([
      new TableOrderLifecycle(
        prisma,
        new TableService(prisma, audit, emitter as never),
        emitter as never,
      ),
      new DeliveryOrderLifecycle(prisma, emitter as never),
    ]),
    {
      earnOnCompletionTx: () => Promise.resolve(undefined),
      releaseRedemptionTx: () => Promise.resolve(0),
    } as never,
    tax,
    consumption,
    menu,
    emitter as never,
    {} as never,
    undefined,
    // ORD-3: the instant sale port, as PaymentModule provides it.
    payments,
  );
  const qr = new CustomerOrderService(
    prisma,
    gateway as never,
    {} as never,
    { trackOrder: () => Promise.resolve(undefined) } as never,
    { isOrderPaymentConfigured: () => false } as never,
    tax,
    orders,
    stock,
    emitter as never,
    memoryCache() as never,
  );
  return {
    prisma,
    menu,
    orders,
    payments,
    drawers,
    tax,
    stock,
    audit,
    qr,
    events,
  };
}
