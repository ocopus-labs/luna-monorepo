import { OrderService } from 'src/modules/order/order.service';
import { OrderLifecycleHooks } from 'src/modules/order/order-lifecycle-hooks';
import { TableOrderLifecycle } from 'src/modules/table/table-order.lifecycle';
import { DeliveryOrderLifecycle } from 'src/modules/delivery/delivery-order.lifecycle';

/**
 * ORD-2: the table and delivery packs' order hooks, wired by hand as the app
 * wires them (`ORDER_LIFECYCLE_HOOKS`). `tables` is the TableService (or a
 * stub of the methods a spec needs: `findByIdOrFail`, `startSession`,
 * `seatReservationForTable`).
 */
export function orderPacks(
  prisma: unknown,
  tables: unknown,
  emitter: unknown,
): OrderLifecycleHooks {
  return OrderLifecycleHooks.of(packHooks(prisma, tables, emitter));
}

function packHooks(prisma: unknown, tables: unknown, emitter: unknown) {
  return [
    new TableOrderLifecycle(
      prisma as never,
      (tables ?? {}) as never,
      emitter as never,
    ),
    new DeliveryOrderLifecycle(prisma as never, emitter as never),
  ] as const;
}

/**
 * `new OrderService(...)` with the arguments the specs have always passed,
 * where the fourth was the TableService: it becomes the packs' hooks over
 * that TableService, the service's own prisma (1st) and event emitter (9th).
 * Specs that reach for `service.tableService` (to stub a method mid-test)
 * get the table hook's TableService, so they read as before.
 */
export function orderServiceWithPacks(
  ...args: ConstructorParameters<typeof OrderService>
): OrderService {
  const wired = [...args] as ConstructorParameters<typeof OrderService>;
  const hooks = packHooks(args[0], args[3] as unknown, args[8]);
  const table = hooks[0] as unknown as { tables: unknown };
  wired[3] = OrderLifecycleHooks.of([...hooks]);
  const service = new OrderService(...wired);
  Object.defineProperty(service, 'tableService', {
    get: () => table.tables,
    set: (value: unknown) => {
      table.tables = value;
    },
  });
  return service;
}
