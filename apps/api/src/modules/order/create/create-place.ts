// CH-6: where the order sits (the table pack's `beforeCreate`) and whose
// it is (the customer), then its number and lines.
import { lineFoodMark, type BusinessId } from '@ocopus/domain';
import { NotFoundException } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import { generateOrderNumber } from 'src/lib/common';
import { lineTranslations } from 'src/lib/menu/menu-name-translations';
import type { OrderBeforeCreateContext } from 'src/lib/orders/order-lifecycle';
import type { PricedLine } from '../order-line-pricing';
import type { CreateOrderDto } from '../dto';
import type { OrderItem } from '../interfaces';
import type {
  CreateContext,
  CreateLines,
  CreateOrderDeps,
  CreatePlace,
  CreateRequest,
  CreateStart,
} from '../interfaces/order-create.interface';

function beforeCreateContext(
  req: CreateRequest,
  ctx: CreateContext,
): OrderBeforeCreateContext {
  return {
    businessId: req.businessId,
    orderType: req.dto.orderType,
    tableId: req.dto.tableId,
    tableChoice: req.dto.tableChoice,
    outlet: {
      enabledFeatures: ctx.outlet?.enabledFeatures ?? [],
      timezone: ctx.outlet?.timezone ?? null,
    },
    offline: req.offline,
    lenient: req.lenient,
  };
}

async function assertCustomerHere(
  businessId: BusinessId,
  customerId: string | undefined,
  deps: CreateOrderDeps,
): Promise<void> {
  if (!customerId) return;
  const customer = await deps.prisma.customer.findFirst({
    where: { id: customerId, businessId },
    select: { id: true },
  });
  if (!customer) throw new NotFoundException('Customer not found');
}

/**
 * ORD-2: the order's table is the table pack's (`beforeCreate`): it checks
 * the id belongs to this business (ORD-11, ORD-41), asks staff about a due
 * booking (QA P1-6), drops a table taken out of service offline (§4.3) and
 * reads the order's `table` for the response (display fields only), so the
 * insert needs no read-back. A table no hook claimed is refused here, so a
 * foreign id never reaches the FK.
 */
export async function resolveCreatePlace(
  req: CreateRequest,
  ctx: CreateContext,
  deps: CreateOrderDeps,
): Promise<CreatePlace> {
  const lifecycle = beforeCreateContext(req, ctx);
  await deps.lifecycle.beforeCreate(lifecycle);
  if (req.dto.tableId && !lifecycle.table) {
    throw new NotFoundException('Table not found');
  }
  const drop = !!lifecycle.table?.drop;
  const dto: CreateOrderDto = drop
    ? { ...req.dto, tableId: undefined }
    : req.dto;
  await assertCustomerHere(req.businessId, dto.customerId, deps);
  const table = drop ? null : (lifecycle.table?.row ?? null);
  return { dto, lifecycle, table };
}

/** The line's variant and options, as priced. */
const pricedOptionFields = (line: PricedLine) => ({
  ...(line.variant && {
    variantId: line.variant.id,
    variant: line.variant,
  }),
  ...(line.modifiers && { modifiers: line.modifiers }),
});

/** Ready to serve (bottled water): handed over as sold, never queued. */
const readyStateFields = (readyToServe: boolean) => ({
  status: readyToServe ? ('ready' as const) : ('pending' as const),
  ...(readyToServe && { readyToServe: true }),
});

interface LineAt {
  line: PricedLine;
  lineIndex: number;
}

/**
 * Sold over an out state, the offline price it was captured at, RX-20's
 * line discount (worked out against `totalPrice`, the gross line) and its
 * own seller, when on the team.
 */
function lineSaleFields(
  { line, lineIndex }: LineAt,
  req: CreateRequest,
  lines: CreateLines,
  deps: CreateOrderDeps,
) {
  return {
    ...(lines.overridden.has(lineIndex) && { stockOverride: true }),
    ...deps.underChargedStamp(req.offline, lineIndex, line),
    ...(line.lineDiscount && { lineDiscount: line.lineDiscount }),
    ...(lines.sales?.soldBy[lineIndex] && {
      soldBy: lines.sales.soldBy[lineIndex],
    }),
  };
}

interface ItemBuild {
  req: CreateRequest;
  lines: CreateLines;
  orderType: CreateOrderDto['orderType'];
  deps: CreateOrderDeps;
}

/** Order lines carry the server's prices, names and options. */
function orderItemOf(at: LineAt, b: ItemBuild): OrderItem {
  const { line, lineIndex } = at;
  const menuItem = line.menuItem;
  const readyToServe = b.deps.readyToServeOf(
    b.lines.menu,
    menuItem,
    b.orderType,
  );
  return {
    // Offline: the device's line id, so a later void or KDS bump it
    // captured can name the line (W2).
    id: b.req.offline?.fields.lineIds?.[lineIndex] ?? uuidv4(),
    menuItemId: menuItem.id,
    name: line.name,
    // i18n PR 4: the menu's Hindi / Marathi names, for the KDS and KOT in
    // the kitchen's language. Display only, never priced.
    ...lineTranslations(menuItem),
    // CQ-20: the veg mark the KDS and KOT show. Display only.
    ...lineFoodMark(menuItem),
    quantity: line.quantity,
    basePrice: line.basePrice,
    totalPrice: line.totalPrice,
    ...pricedOptionFields(line),
    ...readyStateFields(readyToServe),
    categoryId: menuItem.categoryId,
    ...lineSaleFields(at, b.req, b.lines, b.deps),
  };
}

/** The order's number, placed time and lines. */
export function startOrder(
  req: CreateRequest,
  lines: CreateLines,
  place: CreatePlace,
  deps: CreateOrderDeps,
): CreateStart {
  const orderNumber = generateOrderNumber();
  const now = req.now.toISOString();
  const build: ItemBuild = {
    req,
    lines,
    orderType: place.dto.orderType,
    deps,
  };
  const items = lines.priced.map((line, lineIndex) =>
    orderItemOf({ line, lineIndex }, build),
  );
  return { orderNumber, now, items };
}
