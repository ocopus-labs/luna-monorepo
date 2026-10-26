import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import {
  businessKindOf,
  canSeeStockCost,
  registeredGstinOf,
  STOCK_TRANSFER_CANCELLABLE,
  STOCK_TRANSFER_RECEIVABLE,
  transferPartnerRefusal,
  variantLabel,
  type StockTransferSide,
  type StockTransferStatus,
  type TransferPartyFacts,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { readPricingMenu } from 'src/modules/catalog';
import { issueGstNoteNumberInTx } from 'src/modules/tax';
import { TenantContext } from 'src/lib/tenant';
import { enqueueAccounting } from 'src/lib/accounting';
import { franchiseCoverageRefusal, outletCoverage } from 'src/lib/billing';
import { dec, roundQty, ZERO, type Decimal } from 'src/lib/inventory';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  isUniqueViolation,
  requestFingerprint,
} from 'src/lib/common/utils/idempotency.util';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { postMovements, type MovementInput } from '../stock-ledger';
import { StockAvailabilityService } from '../stock-availability.service';
import { loadInventoryFlags } from '../inventory-flags';
import {
  ensureBrandVariantStock,
  refsWithoutLink,
} from '../variant-stock-link';
import type { InventoryActor } from '../inventory.service';
import type {
  CancelTransferDto,
  CreateTransferDto,
  DispatchTransferDto,
  ReceiveTransferDto,
  StockElsewhereResponseDto,
  StockTransferDto,
  TransferActionDto,
  TransferLineDto,
  TransferPartnerDto,
} from '../dto/transfer.dto';
import {
  allLinesAccounted,
  settleLine,
  parseQtyBase,
  sumMoney,
} from './transfer-math';
import {
  findStockRecipe,
  placeAtDestination,
  resolveCatalogLines,
  stockLinkOf,
  type ResolvedCatalogLine,
  type TransferCatalogItem,
} from './transfer-lines';
import {
  elsewhereOutlets,
  onHandElsewhere,
  type ElsewhereProduct,
} from './stock-elsewhere';
import {
  addressPartsOf,
  transferChallanPdfDoc,
  transferEwbSource,
  type TransferDocInput,
  type TransferDocParty,
  type TransferEwbSource,
} from './transfer-documents';

/** What the service reads about each outlet of a transfer. */
interface Outlet extends TransferPartyFacts {
  name: string;
  kind: string;
  timeZone: string;
  currency: string;
  address: unknown;
}

const OUTLET_SELECT = {
  id: true,
  name: true,
  ownerId: true,
  franchiseId: true,
  franchiseRelation: true,
  status: true,
  closingRequestedAt: true,
  settings: true,
  businessKind: true,
  timezone: true,
  currency: true,
  address: true,
} satisfies Prisma.BusinessSelect;

const TRANSFER_INCLUDE = {
  lines: { orderBy: { lineNo: 'asc' } },
  receipts: { orderBy: { receivedAt: 'asc' } },
} satisfies Prisma.StockTransferInclude;
type TransferRow = Prisma.StockTransferGetPayload<{
  include: typeof TRANSFER_INCLUDE;
}>;

type Tx = Prisma.TransactionClient;
/** A transfer as `view` reads it (lists carry only the line count). */
type ViewRow = Omit<TransferRow, 'lines' | 'receipts'> & {
  lines?: TransferRow['lines'];
  receipts?: TransferRow['receipts'];
  _count?: { lines: number };
};

const fixed3 = (v: Prisma.Decimal | null) => (v == null ? null : v.toFixed(3));
const fixed2 = (v: Prisma.Decimal | null) => (v == null ? null : v.toFixed(2));

/**
 * Stock transfers between outlets of one entity on one GSTIN (RX-09,
 * retail-erp-plan §6 lane S, retail-plan §2.4).
 *
 * Tenant model: a transfer is a two-party document. Its rows are read only
 * where the acting outlet is the source (`business_id`) or the destination
 * (`to_business_id`); the other outlet's identity comes from one cross-tenant
 * read of `businesses`, and only after the partner rule
 * (`transferPartnerRefusal`, the RX-23 entity rule) holds. Every action
 * writes only its own side's columns and posts only to its own outlet's
 * stock ledger, inside one transaction under the transfer's row lock:
 * - create: the source's stock items are resolved (cross-tenant read when the
 *   destination asks), lines and header written;
 * - approve / dispatch: source only; dispatch posts `transfer_out` at the
 *   source's weighted average (refusing to go below zero), issues the
 *   challan from the source's `delivery_challan` series and enqueues the
 *   accounting document;
 * - receive: destination only; `transfer_in` at the dispatched cost (WAC
 *   recompute at the destination), damaged kept out, discrepancies valued
 *   on close, accounting enqueued for the destination (version = receipt).
 * Stock rows lock in item-id order (`postMovements`). Every write carries an
 * idempotency key: a retry returns the first result and posts nothing more.
 */
@Injectable()
export class TransferService {
  private readonly logger = new Logger(TransferService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
    private readonly pdf: PdfService,
  ) {}

  // ── Outlets and the partner rule ───────────────────────────────────

  /** The outlets by id (one cross-tenant read of `businesses`). */
  private async outlets(
    db: Pick<Tx, 'business'>,
    ids: readonly string[],
  ): Promise<Map<string, Outlet>> {
    const rows = await TenantContext.runCrossTenant(() =>
      db.business.findMany({
        where: { id: { in: [...new Set(ids)] } },
        select: OUTLET_SELECT,
      }),
    );
    return new Map(
      rows.map((r) => [
        r.id,
        {
          id: r.id,
          name: r.name,
          ownerId: r.ownerId,
          franchiseId: r.franchiseId,
          franchiseRelation: r.franchiseRelation,
          status: r.status,
          closingRequestedAt: r.closingRequestedAt,
          gstin: registeredGstinOf(r.settings),
          kind: businessKindOf(r.businessKind),
          timeZone:
            r.timezone && isValidTimeZone(r.timezone) ? r.timezone : 'UTC',
          currency: r.currency || 'INR',
          address: r.address,
        },
      ]),
    );
  }

  /**
   * The acting outlet and its partner, after the partner rule: 404 when the
   * other outlet is not one it may see, 409 for a sale / a second GSTIN /
   * an inactive outlet.
   */
  private async partners(
    db: Pick<Tx, 'business'>,
    actingId: string,
    otherId: string,
  ): Promise<{ acting: Outlet; other: Outlet }> {
    if (actingId === otherId) {
      throw new BadRequestException({
        code: 'TRANSFER_SAME_OUTLET',
        message: 'Pick a different outlet to move stock to.',
      });
    }
    const map = await this.outlets(db, [actingId, otherId]);
    const acting = map.get(actingId);
    const other = map.get(otherId);
    if (!acting) throw new NotFoundException('Business not found');
    const refusal = other ? transferPartnerRefusal(acting, other) : 'not_found';
    if (!refusal) return { acting, other: other };
    switch (refusal) {
      case 'same_outlet':
        throw new BadRequestException({
          code: 'TRANSFER_SAME_OUTLET',
          message: 'Pick a different outlet to move stock to.',
        });
      case 'needs_sale':
        throw new ConflictException({
          code: 'TRANSFER_NEEDS_SALE',
          message:
            'That outlet is a separate business. Sell the stock to it on a tax invoice instead.',
        });
      case 'needs_invoice':
        throw new ConflictException({
          code: 'TRANSFER_NEEDS_INVOICE',
          message:
            'That outlet is on a different GSTIN, so this needs a tax invoice, not a delivery challan. Transfers across GSTINs are coming soon.',
        });
      case 'inactive':
        throw new ConflictException({
          code: 'TRANSFER_PARTNER_INACTIVE',
          message: 'That outlet is closed or closing, so it can’t move stock.',
        });
      default:
        throw new NotFoundException({
          code: 'TRANSFER_PARTNER_NOT_FOUND',
          message: 'That outlet wasn’t found.',
        });
    }
  }

  /**
   * RX-36: `stock-transfers` is ENTERPRISE and needs franchise coverage on
   * BOTH outlets (`outletCoverage`, batched). A lapsed (grace) outlet is
   * read-only here, as for HQ writes.
   */
  private async assertCovered(outlets: readonly Outlet[]): Promise<void> {
    const coverage = await TenantContext.runCrossTenant(() =>
      outletCoverage(
        this.prisma,
        outlets.map((o) => o.id),
      ),
    );
    const missing = outlets.filter(
      (o) => coverage.get(o.id)?.state !== 'covered',
    );
    if (missing.length) {
      throw franchiseCoverageRefusal(
        missing.map((o) => {
          const c = coverage.get(o.id);
          return {
            businessId: o.id,
            name: o.name,
            state: c?.state ?? 'uncovered',
            graceUntil: c?.graceUntil ?? null,
          };
        }),
      );
    }
  }

  /** Run `fn` as a read of the source's rows (cross-tenant when it isn't us). */
  private asSource<T>(
    actingId: string,
    sourceId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    return actingId === sourceId ? fn() : TenantContext.runCrossTenant(fn);
  }

  // ── Reads ──────────────────────────────────────────────────────────

  /** A transfer this outlet is a party to, or 404 (never another's). */
  private async load(
    db: Pick<Tx, 'stockTransfer'>,
    businessId: string,
    id: string,
  ): Promise<TransferRow> {
    const row = await db.stockTransfer.findFirst({
      where: {
        id,
        OR: [{ businessId }, { toBusinessId: businessId }],
      },
      include: TRANSFER_INCLUDE,
    });
    if (!row) {
      throw new NotFoundException({
        code: 'TRANSFER_NOT_FOUND',
        message: 'This transfer wasn’t found.',
      });
    }
    return row;
  }

  private static view(
    row: ViewRow,
    actingId: string,
    outlets: ReadonlyMap<string, Outlet>,
    canSeeCost: boolean,
  ): StockTransferDto {
    const side: StockTransferSide =
      row.businessId === actingId ? 'source' : 'destination';
    const money = (v: Prisma.Decimal | null) => (canSeeCost ? fixed2(v) : null);
    const outlet = (id: string) => {
      const o = outlets.get(id);
      return { id, name: o?.name ?? '', kind: o?.kind ?? 'store' };
    };
    const lines: TransferLineDto[] = (row.lines ?? []).map((l) => ({
      id: l.id,
      lineNo: l.lineNo,
      name: l.name,
      sku: l.sku,
      hsnCode: l.hsnCode,
      baseUnit: l.baseUnit,
      catalogItemId: l.catalogItemId,
      variantId: l.variantId,
      fromItemId: side === 'source' ? l.fromItemId : null,
      toItemId: side === 'destination' ? l.toItemId : null,
      qtyRequested: l.qtyRequestedBase.toFixed(3),
      qtySent: fixed3(l.qtySentBase),
      qtyReceived: l.qtyReceivedBase.toFixed(3),
      qtyDamaged: l.qtyDamagedBase.toFixed(3),
      qtyShort: l.qtyShortBase.toFixed(3),
      qtyExcess: l.qtyExcessBase.toFixed(3),
      unitCost: canSeeCost && l.unitCostBase ? l.unitCostBase.toFixed(6) : null,
      valueSent: money(l.valueSent),
      valueReceived: money(l.valueReceived),
      valueShort: money(l.valueShort),
      valueExcess: money(l.valueExcess),
      valueDamaged: money(l.valueDamaged),
      valueRounding: money(l.valueRounding),
    }));
    return {
      id: row.id,
      status: row.status,
      side,
      from: outlet(row.businessId),
      to: outlet(row.toBusinessId),
      createdBy:
        row.createdInBusinessId === row.businessId ? 'source' : 'destination',
      note: row.note,
      challanNumber: row.challanNumber,
      challanDate: row.challanDate
        ? row.challanDate.toISOString().slice(0, 10)
        : null,
      gstin: row.gstin,
      createdAt: row.createdAt.toISOString(),
      approvedAt: row.approvedAt?.toISOString() ?? null,
      dispatchedAt: row.dispatchedAt?.toISOString() ?? null,
      closedAt: row.closedAt?.toISOString() ?? null,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      cancelReason: row.cancelReason,
      valueSent: money(row.valueSent),
      valueReceived: money(row.valueReceived),
      valueShort: money(row.valueShort),
      valueExcess: money(row.valueExcess),
      valueDamaged: money(row.valueDamaged),
      valueRounding: money(row.valueRounding),
      lineCount: row.lines ? row.lines.length : (row._count?.lines ?? 0),
      lines,
      receipts: (row.receipts ?? []).map((r) => ({
        id: r.id,
        receivedAt: r.receivedAt.toISOString(),
        receivedByName: r.receivedByName,
        closes: r.closes,
        value: money(r.value),
        note: r.note,
      })),
    };
  }

  async get(
    businessId: string,
    id: string,
    role: string | null | undefined,
  ): Promise<StockTransferDto> {
    const row = await this.load(this.prisma, businessId, id);
    const outlets = await this.outlets(this.prisma, [
      row.businessId,
      row.toBusinessId,
    ]);
    return TransferService.view(
      row,
      businessId,
      outlets,
      canSeeStockCost(role),
    );
  }

  async list(
    businessId: string,
    q: {
      status?: StockTransferStatus;
      direction?: 'in' | 'out';
      limit: number;
      offset: number;
    },
    role: string | null | undefined,
  ): Promise<{ transfers: StockTransferDto[]; total: number }> {
    const where: Prisma.StockTransferWhereInput = {
      ...(q.direction === 'out'
        ? { businessId }
        : q.direction === 'in'
          ? { toBusinessId: businessId }
          : { OR: [{ businessId }, { toBusinessId: businessId }] }),
      ...(q.status && { status: q.status }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.stockTransfer.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
        include: { _count: { select: { lines: true } } },
      }),
      this.prisma.stockTransfer.count({ where }),
    ]);
    const outlets = await this.outlets(
      this.prisma,
      rows.flatMap((r) => [r.businessId, r.toBusinessId]),
    );
    const cost = canSeeStockCost(role);
    return {
      transfers: rows.map((r) =>
        TransferService.view(r, businessId, outlets, cost),
      ),
      total,
    };
  }

  /**
   * The outlets this one may move stock with by challan: same brand
   * (company outlets, warehouses included) or same owner on the same side,
   * active, on the same GSTIN. Names and kinds only (the "stock elsewhere"
   * read with quantities is RX-10).
   */
  async partnersOf(businessId: string): Promise<TransferPartnerDto[]> {
    const acting = (await this.outlets(this.prisma, [businessId])).get(
      businessId,
    );
    if (!acting) throw new NotFoundException('Business not found');
    const siblings = await this.siblings(acting);
    return siblings
      .filter((o) => !transferPartnerRefusal(acting, o))
      .map((o) => ({ id: o.id, name: o.name, kind: o.kind }));
  }

  /**
   * The acting outlet's active, not-closing siblings: same brand or same
   * owner (one cross-tenant read, names and facts only). Callers apply the
   * partner rule; nothing here is a caller-supplied id.
   */
  private async siblings(acting: Outlet): Promise<Outlet[]> {
    const rows = await TenantContext.runCrossTenant(() =>
      this.prisma.business.findMany({
        where: {
          id: { not: acting.id },
          status: 'active',
          closingRequestedAt: null,
          OR: [
            ...(acting.franchiseId
              ? [{ franchiseId: acting.franchiseId }]
              : []),
            { ownerId: acting.ownerId },
          ],
        },
        select: { id: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: 500,
      }),
    );
    const map = await this.outlets(
      this.prisma,
      rows.map((r) => r.id),
    );
    return rows.map((r) => map.get(r.id)).filter((o): o is Outlet => !!o);
  }

  /**
   * "Other branches" (RX-10): one product's on-hand at this outlet's
   * siblings (`elsewhereOutlets`: the same entity, active, on Enterprise
   * coverage or in grace), quantities only. The product is resolved here
   * first (a catalog variant's stock link and SKU, or this outlet's stock
   * item), then placed at each sibling the way a transfer receive would
   * (its own variant link, else the same SKU). The sibling set is the
   * server's; the caller names only its own product.
   */
  async stockElsewhere(
    businessId: string,
    q: { catalogItemId?: string; variantId?: string; inventoryItemId?: string },
  ): Promise<StockElsewhereResponseDto> {
    if (
      !!q.catalogItemId === !!q.inventoryItemId ||
      (q.variantId && !q.catalogItemId)
    ) {
      throw new BadRequestException({
        code: 'TRANSFER_LINE_INVALID',
        message: 'Ask about one product or one stock item.',
        details: { reason: 'target' },
      });
    }
    const acting = (await this.outlets(this.prisma, [businessId])).get(
      businessId,
    );
    if (!acting) throw new NotFoundException('Business not found');
    const { product, name } = await this.productHere(businessId, q);
    // A closed or closing outlet reads no one else's stock.
    if (acting.status !== 'active' || acting.closingRequestedAt) {
      return { name, sku: product.sku, outlets: [] };
    }

    const siblings = await this.siblings(acting);
    const coverage = siblings.length
      ? await TenantContext.runCrossTenant(() =>
          outletCoverage(
            this.prisma,
            siblings.map((o) => o.id),
          ),
        )
      : new Map<string, { state: string }>();
    const listed = elsewhereOutlets(acting, siblings, (id) => {
      const state = coverage.get(id)?.state;
      return state === 'covered' || state === 'grace';
    });
    if (!listed.length) return { name, sku: product.sku, outlets: [] };

    const ids = listed.map((o) => o.id);
    const { recipes, items } = await TenantContext.runCrossTenant(async () => {
      const recipes = product.catalogItemId
        ? await this.prisma.recipe.findMany({
            where: {
              businessId: { in: ids },
              menuItemId: product.catalogItemId,
              ...(product.variantId
                ? { ownerType: 'catalog_option', optionId: product.variantId }
                : { ownerType: 'catalog_item', optionId: null }),
            },
            select: {
              businessId: true,
              ownerType: true,
              menuItemId: true,
              optionId: true,
              lines: { select: { inventoryItemId: true } },
            },
            take: ids.length * 4,
          })
        : [];
      const linked = [
        ...new Set(
          recipes.flatMap((r) => r.lines.map((l) => l.inventoryItemId)),
        ),
      ];
      const or: Prisma.InventoryItemWhereInput[] = [
        ...(linked.length ? [{ id: { in: linked } }] : []),
        ...(product.sku
          ? [{ sku: { equals: product.sku, mode: 'insensitive' as const } }]
          : []),
      ];
      const items = or.length
        ? await this.prisma.inventoryItem.findMany({
            where: { businessId: { in: ids }, OR: or },
            select: {
              id: true,
              businessId: true,
              sku: true,
              baseUnit: true,
              isActive: true,
              trackStock: true,
              stockBase: true,
            },
            orderBy: [{ businessId: 'asc' }, { id: 'asc' }],
            take: ids.length * 4,
          })
        : [];
      return { recipes, items };
    });
    const onHand = onHandElsewhere(
      ids,
      product,
      recipes,
      items.map((i) => ({ ...i, stockBase: i.stockBase.toFixed(3) })),
    );
    return {
      name,
      sku: product.sku,
      outlets: listed.map((o) => {
        const held = onHand.get(o.id) ?? null;
        return {
          id: o.id,
          name: o.name,
          kind: o.kind,
          onHand: held?.onHand ?? null,
          baseUnit: held?.baseUnit ?? null,
          transferable: o.transferable,
        };
      }),
    };
  }

  /** The product as this outlet knows it: catalog ids (when linked) and SKU. */
  private async productHere(
    businessId: string,
    q: { catalogItemId?: string; variantId?: string; inventoryItemId?: string },
  ): Promise<{ product: ElsewhereProduct; name: string }> {
    const select = {
      ownerType: true,
      menuItemId: true,
      optionId: true,
      lines: { select: { inventoryItemId: true } },
    } as const;
    if (q.inventoryItemId) {
      const item = await this.prisma.inventoryItem.findFirst({
        where: { id: q.inventoryItemId, businessId },
        select: { id: true, name: true, sku: true },
      });
      if (!item) throw new NotFoundException('Stock item not found');
      const links = await this.prisma.recipe.findMany({
        where: {
          businessId,
          ownerType: { in: ['catalog_option', 'catalog_item'] },
          lines: { some: { inventoryItemId: item.id } },
        },
        select,
        orderBy: { id: 'asc' },
        take: 20,
      });
      const link = links.find(
        (r) => r.menuItemId && stockLinkOf(r) === item.id,
      );
      return {
        product: {
          catalogItemId: link?.menuItemId ?? null,
          variantId:
            link?.ownerType === 'catalog_option'
              ? (link.optionId ?? null)
              : null,
          sku: item.sku || null,
        },
        name: item.name,
      };
    }
    const catalogItemId = q.catalogItemId ?? '';
    const menu = await readPricingMenu(
      this.prisma,
      businessId,
      [catalogItemId],
      0,
    );
    const cat = menu.items.find((i) => i.id === catalogItemId) as unknown as
      (TransferCatalogItem & { sku?: string }) | undefined;
    if (!cat) throw new NotFoundException('Product not found');
    const variant = q.variantId
      ? (cat.variants ?? []).find((v) => v.id === q.variantId)
      : undefined;
    if (q.variantId && !variant) {
      throw new NotFoundException('Variant not found');
    }
    const recipes = await this.prisma.recipe.findMany({
      where: {
        businessId,
        menuItemId: cat.id,
        ...(variant
          ? { ownerType: 'catalog_option', optionId: variant.id }
          : { ownerType: 'catalog_item', optionId: null }),
      },
      select,
    });
    const linked = stockLinkOf(
      findStockRecipe(recipes, cat.id, variant?.id ?? null),
    );
    const stock = linked
      ? await this.prisma.inventoryItem.findFirst({
          where: { id: linked, businessId },
          select: { sku: true },
        })
      : null;
    return {
      product: {
        catalogItemId: cat.id,
        variantId: variant?.id ?? null,
        sku: stock?.sku || variant?.sku || cat.sku || null,
      },
      name: variant ? `${cat.name} · ${variantLabel(cat, variant)}` : cat.name,
    };
  }

  // ── Create ─────────────────────────────────────────────────────────

  async create(
    businessId: string,
    dto: CreateTransferDto,
    actor: InventoryActor,
  ): Promise<{ transfer: StockTransferDto; idempotentReplay?: boolean }> {
    const sourceId = dto.fromBusinessId;
    const destId = dto.toBusinessId;
    if (sourceId !== businessId && destId !== businessId) {
      throw new ForbiddenException({
        code: 'TRANSFER_WRONG_SIDE',
        message: 'A transfer you create starts or ends at this outlet.',
        details: { side: null },
      });
    }
    const hash = requestFingerprint(dto);
    const prior = await this.prisma.stockTransfer.findFirst({
      where: { createdInBusinessId: businessId, createKey: dto.idempotencyKey },
      select: { id: true, createHash: true },
    });
    if (prior) return this.replayCreate(businessId, prior, hash, actor);

    const otherId = sourceId === businessId ? destId : sourceId;
    const { acting, other } = await this.partners(
      this.prisma,
      businessId,
      otherId,
    );
    await this.assertCovered([acting, other]);
    const lines = await this.asSource(businessId, sourceId, () =>
      // RX-39: only the source links its own brand variants (a destination
      // asking never writes rows into the partner outlet).
      this.resolveSourceLines(sourceId, dto, {
        link: sourceId === businessId,
        userId: actor.userId,
      }),
    );

    const asSource = sourceId === businessId;
    try {
      const id = await this.prisma.$transaction(async (tx) => {
        const created = await tx.stockTransfer.create({
          data: {
            businessId: sourceId,
            toBusinessId: destId,
            status: asSource ? 'approved' : 'requested',
            createdInBusinessId: businessId,
            createKey: dto.idempotencyKey,
            createHash: hash,
            note: dto.note?.trim() || null,
            createdBy: actor.userId,
            createdByName: actor.name,
            ...(asSource && {
              approvedBy: actor.userId,
              approvedAt: new Date(),
            }),
            lines: {
              create: lines.map((l, i) => ({
                businessId: sourceId,
                lineNo: i + 1,
                fromItemId: l.fromItemId,
                catalogItemId: l.catalogItemId,
                variantId: l.variantId,
                sku: l.sku,
                name: l.name,
                hsnCode: l.hsnCode,
                baseUnit: l.baseUnit,
                qtyRequestedBase: l.qtyBase.toFixed(3),
              })),
            },
          },
          select: { id: true },
        });
        await this.audit(tx, businessId, actor, 'inventory.transfer_created', {
          transferId: created.id,
          side: asSource ? 'source' : 'destination',
          otherBusinessId: otherId,
          lines: lines.length,
        });
        return created.id;
      });
      return { transfer: await this.get(businessId, id, actor.role) };
    } catch (err) {
      if (isUniqueViolation(err)) {
        const again = await this.prisma.stockTransfer.findFirst({
          where: {
            createdInBusinessId: businessId,
            createKey: dto.idempotencyKey,
          },
          select: { id: true, createHash: true },
        });
        if (again) return this.replayCreate(businessId, again, hash, actor);
      }
      throw err;
    }
  }

  private async replayCreate(
    businessId: string,
    prior: { id: string; createHash: string },
    hash: string,
    actor: InventoryActor,
  ) {
    if (prior.createHash !== hash) throw keyReused();
    return {
      transfer: await this.get(businessId, prior.id, actor.role),
      idempotentReplay: true,
    };
  }

  /** The request's lines as the source's stock items (validated). */
  private async resolveSourceLines(
    sourceId: string,
    dto: CreateTransferDto,
    opts: { link: boolean; userId: string | null },
  ): Promise<
    Array<{
      fromItemId: string;
      catalogItemId: string | null;
      variantId: string | null;
      sku: string;
      name: string;
      hsnCode: string | null;
      baseUnit: string;
      qtyBase: Decimal;
    }>
  > {
    const parsed = dto.lines.map((l, index) => {
      const qtyBase = parseQtyBase(l.qty, { allowZero: false });
      const byCatalog = !!l.catalogItemId;
      if (!qtyBase || byCatalog === !!l.inventoryItemId) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_LINE_INVALID',
          message: qtyBase
            ? 'Each line names a product or a stock item, not both.'
            : 'Enter a quantity above zero on every line.',
          details: { index, reason: qtyBase ? 'target' : 'qty' },
        });
      }
      return { index, qtyBase, ...l };
    });
    const catalogRefs = parsed
      .filter((l) => l.catalogItemId)
      .map((l) => ({
        index: l.index,
        catalogItemId: l.catalogItemId,
        variantId: l.variantId ?? null,
      }));
    let resolved = new Map<number, ResolvedCatalogLine>();
    if (catalogRefs.length) {
      const itemIds = [...new Set(catalogRefs.map((r) => r.catalogItemId))];
      const variantIds = [
        ...new Set(
          catalogRefs.flatMap((r) => (r.variantId ? [r.variantId] : [])),
        ),
      ];
      const menu = await readPricingMenu(this.prisma, sourceId, itemIds, 0);
      const readRecipes = () =>
        this.prisma.recipe.findMany({
          where: {
            businessId: sourceId,
            menuItemId: { in: itemIds },
            OR: [
              { ownerType: 'catalog_option', optionId: { in: variantIds } },
              { ownerType: 'catalog_item', optionId: null },
            ],
          },
          select: {
            ownerType: true,
            menuItemId: true,
            optionId: true,
            lines: { select: { inventoryItemId: true } },
          },
        });
      let recipes = await readRecipes();
      // RX-39: a brand variant without a stock link at the source gets one
      // first (this transfer is its first stock touch there), when the
      // source itself creates the transfer. Its own short transaction: the
      // link is idempotent and stays if the transfer then fails.
      const unlinked = opts.link ? refsWithoutLink(catalogRefs, recipes) : [];
      if (unlinked.length) {
        const made = await ensureBrandVariantStock(
          this.prisma,
          sourceId,
          unlinked,
          opts.userId,
        );
        if (made.linked) recipes = await readRecipes();
      }
      resolved = resolveCatalogLines(
        catalogRefs,
        new Map(
          menu.items.map((i) => [i.id, i as unknown as TransferCatalogItem]),
        ),
        recipes,
      );
    }
    const itemIdOf = (l: (typeof parsed)[number]) =>
      l.catalogItemId
        ? resolved.get(l.index).inventoryItemId
        : l.inventoryItemId;
    const ids = [...new Set(parsed.map(itemIdOf))];
    const items = await this.prisma.inventoryItem.findMany({
      where: { id: { in: ids }, businessId: sourceId },
      select: {
        id: true,
        name: true,
        sku: true,
        baseUnit: true,
        isActive: true,
        trackStock: true,
      },
    });
    const byId = new Map(items.map((i) => [i.id, i]));
    const seen = new Set<string>();
    return parsed.map((l) => {
      const id = itemIdOf(l);
      const item = byId.get(id);
      if (!item || !item.isActive) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_LINE_INVALID',
          message:
            'A line names a stock item that isn’t active here. Pick it again.',
          details: { index: l.index, reason: 'unknown_item' },
        });
      }
      if (!item.trackStock) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_ITEM_NOT_TRACKED',
          message: `${item.name} doesn’t track stock, so it can’t be moved.`,
          details: { index: l.index, item: item.name },
        });
      }
      if (seen.has(id)) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_LINE_INVALID',
          message: `${item.name} is on this transfer twice. Enter it once with the total.`,
          details: { index: l.index, reason: 'duplicate' },
        });
      }
      seen.add(id);
      const cat = l.catalogItemId ? resolved.get(l.index) : undefined;
      return {
        fromItemId: id,
        catalogItemId: cat?.catalogItemId ?? null,
        variantId: cat?.variantId ?? null,
        sku: item.sku,
        name: cat?.description ?? item.name,
        hsnCode: cat?.hsn ?? null,
        baseUnit: item.baseUnit,
        qtyBase: l.qtyBase,
      };
    });
  }

  // ── Approve / cancel ───────────────────────────────────────────────

  async approve(
    businessId: string,
    id: string,
    dto: TransferActionDto,
    actor: InventoryActor,
  ): Promise<{ transfer: StockTransferDto; idempotentReplay?: boolean }> {
    const head = await this.load(this.prisma, businessId, id);
    this.assertSide(head, businessId, 'source');
    if (head.status === 'approved') {
      return {
        transfer: await this.get(businessId, id, actor.role),
        idempotentReplay: true,
      };
    }
    assertStatus(head.status, ['requested']);
    const { acting, other } = await this.partners(
      this.prisma,
      businessId,
      head.toBusinessId,
    );
    await this.assertCovered([acting, other]);
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.stockTransfer.updateMany({
        where: { id, businessId, status: 'requested' },
        data: {
          status: 'approved',
          approvedBy: actor.userId,
          approvedAt: new Date(),
        },
      });
      if (moved.count !== 1) throw statusChanged();
      await this.audit(tx, businessId, actor, 'inventory.transfer_approved', {
        transferId: id,
        key: dto.idempotencyKey,
      });
    });
    return { transfer: await this.get(businessId, id, actor.role) };
  }

  async cancel(
    businessId: string,
    id: string,
    dto: CancelTransferDto,
    actor: InventoryActor,
  ): Promise<{ transfer: StockTransferDto; idempotentReplay?: boolean }> {
    const head = await this.load(this.prisma, businessId, id);
    if (head.status === 'cancelled') {
      return {
        transfer: await this.get(businessId, id, actor.role),
        idempotentReplay: true,
      };
    }
    assertStatus(head.status, STOCK_TRANSFER_CANCELLABLE);
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.stockTransfer.updateMany({
        where: {
          id,
          OR: [{ businessId }, { toBusinessId: businessId }],
          status: { in: [...STOCK_TRANSFER_CANCELLABLE] },
        },
        data: {
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelledBy: actor.userId,
          cancelReason: dto.reason?.trim() || null,
        },
      });
      if (moved.count !== 1) throw statusChanged();
      await this.audit(tx, businessId, actor, 'inventory.transfer_cancelled', {
        transferId: id,
        key: dto.idempotencyKey,
      });
    });
    return { transfer: await this.get(businessId, id, actor.role) };
  }

  // ── Dispatch (source) ──────────────────────────────────────────────

  async dispatch(
    businessId: string,
    id: string,
    dto: DispatchTransferDto,
    actor: InventoryActor,
  ): Promise<{ transfer: StockTransferDto; idempotentReplay?: boolean }> {
    const hash = requestFingerprint({ id, lines: dto.lines ?? null });
    const head = await this.load(this.prisma, businessId, id);
    this.assertSide(head, businessId, 'source');
    if (head.dispatchKey) {
      // Dispatched already: the same call again is a replay; the same key
      // with other lines is a misuse; another key finds it in transit.
      if (head.dispatchKey !== dto.idempotencyKey) {
        assertStatus(head.status, ['approved']);
      }
      if (head.dispatchHash !== hash) throw keyReused();
      return {
        transfer: await this.get(businessId, id, actor.role),
        idempotentReplay: true,
      };
    }
    assertStatus(head.status, ['approved']);
    // Re-checked now: a GSTIN, brand or plan may have changed since the request.
    const { acting, other } = await this.partners(
      this.prisma,
      businessId,
      head.toBusinessId,
    );
    await this.assertCovered([acting, other]);

    const asked = new Map<string, Decimal>();
    for (const l of dto.lines ?? []) {
      const qty = parseQtyBase(l.qty, { allowZero: true });
      if (
        !qty ||
        asked.has(l.lineId) ||
        !head.lines.some((x) => x.id === l.lineId)
      ) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_LINE_INVALID',
          message:
            'A line isn’t on this transfer, or is in the list twice. Reload it.',
          details: { lineId: l.lineId, reason: qty ? 'line' : 'qty' },
        });
      }
      asked.set(l.lineId, qty);
    }
    const sendQty = new Map(
      head.lines.map((l) => [
        l.id,
        asked.get(l.id) ?? roundQty(l.qtyRequestedBase),
      ]),
    );
    for (const l of head.lines) {
      if (sendQty.get(l.id).gt(l.qtyRequestedBase)) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_LINE_INVALID',
          message: `More ${l.name} than was asked for. Change the request first.`,
          details: { lineId: l.id, reason: 'over_requested' },
        });
      }
    }
    if ([...sendQty.values()].every((q) => q.isZero())) {
      throw new UnprocessableEntityException({
        code: 'TRANSFER_LINE_INVALID',
        message: 'Nothing is being sent. Enter what goes on the van.',
        details: { reason: 'nothing_to_send' },
      });
    }

    const flags = await loadInventoryFlags(this.prisma, businessId);
    const result = await this.prisma
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "stock_transfers" WHERE "id" = ${id} AND "business_id" = ${businessId} FOR UPDATE`;
        const fresh = await tx.stockTransfer.findFirst({
          where: { id, businessId },
          select: { status: true, dispatchKey: true, dispatchHash: true },
        });
        if (!fresh) throw statusChanged();
        if (fresh.dispatchKey) {
          if (fresh.dispatchKey === dto.idempotencyKey) {
            if (fresh.dispatchHash !== hash) throw keyReused();
            return { replay: true, stockStates: [] as never[] };
          }
          throw statusChanged();
        }
        assertStatus(fresh.status, ['approved']);

        const movements: MovementInput[] = head.lines
          .filter((l) => !sendQty.get(l.id).isZero())
          .map((l) => ({
            inventoryItemId: l.fromItemId,
            kind: 'transfer_out',
            qtyBase: sendQty.get(l.id).neg(),
            sourceType: 'transfer_line',
            sourceId: l.id,
            reference: id,
            reason: `Transfer to ${other.name}`,
            floorAtZero: true,
            performedById: actor.userId,
            performedBy: actor.name,
          }));
        const posted = await postMovements(tx, businessId, movements);
        const byItem = new Map(posted.map((p) => [p.inventoryItemId, p]));
        // A line not sent this time keeps the item's current average, so an
        // excess found on it later is valued at a real cost, never ₹0.
        const idle = head.lines.filter((l) => !byItem.has(l.fromItemId));
        const idleCost = new Map(
          (idle.length
            ? await tx.inventoryItem.findMany({
                where: {
                  id: { in: idle.map((l) => l.fromItemId) },
                  businessId,
                },
                select: { id: true, avgCostBase: true },
              })
            : []
          ).map((i) => [i.id, dec(i.avgCostBase)]),
        );
        const values: Decimal[] = [];
        for (const l of head.lines) {
          const p = byItem.get(l.fromItemId);
          const value = p ? p.value.abs() : ZERO;
          values.push(value);
          await tx.stockTransferLine.updateMany({
            where: { id: l.id, transferId: id, businessId },
            data: {
              qtySentBase: sendQty.get(l.id).toFixed(3),
              unitCostBase: (
                p?.unitCostBase ??
                idleCost.get(l.fromItemId) ??
                ZERO
              ).toFixed(6),
              valueSent: value.toFixed(2),
            },
          });
        }
        const now = new Date();
        const challan = await issueGstNoteNumberInTx(
          tx,
          businessId,
          'delivery_challan',
          now,
        );
        if (!challan) throw new NotFoundException('Business not found');
        const moved = await tx.stockTransfer.updateMany({
          where: { id, businessId, status: 'approved', dispatchKey: null },
          data: {
            status: 'in_transit',
            dispatchKey: dto.idempotencyKey,
            dispatchHash: hash,
            dispatchedBy: actor.userId,
            dispatchedByName: actor.name,
            dispatchedAt: now,
            challanNumber: challan.number,
            challanFinancialYear: challan.financialYear,
            challanDate: new Date(
              `${formatDateOnlyInTz(now, acting.timeZone)}T00:00:00.000Z`,
            ),
            gstin: acting.gstin,
            valueSent: sumMoney(values).toFixed(2),
          },
        });
        if (moved.count !== 1) throw statusChanged();
        await enqueueAccounting(tx, {
          businessId,
          docType: 'transfer_challan',
          docId: id,
        });
        await this.audit(
          tx,
          businessId,
          actor,
          'inventory.transfer_dispatched',
          {
            transferId: id,
            challanNumber: challan.number,
            toBusinessId: head.toBusinessId,
            lines: movements.length,
          },
        );
        const stockStates = await this.availability.recompute(
          tx,
          businessId,
          { inventoryItemIds: movements.map((m) => m.inventoryItemId) },
          flags.settings.lowPortionThreshold,
        );
        return { replay: false, stockStates };
      })
      .catch((err: unknown) => {
        if (isUniqueViolation(err)) throw statusChanged();
        throw err;
      });
    if (flags.enabled) {
      emitCatalogStockState(this.eventEmitter, businessId, result.stockStates);
    }
    return {
      transfer: await this.get(businessId, id, actor.role),
      ...(result.replay && { idempotentReplay: true }),
    };
  }

  // ── Receive (destination) ──────────────────────────────────────────

  async receive(
    businessId: string,
    id: string,
    dto: ReceiveTransferDto,
    actor: InventoryActor,
  ): Promise<{ transfer: StockTransferDto; idempotentReplay?: boolean }> {
    const hash = requestFingerprint({
      id,
      lines: dto.lines,
      close: !!dto.close,
      note: dto.note ?? null,
    });
    const prior = await this.prisma.stockTransferReceipt.findFirst({
      where: { businessId, idempotencyKey: dto.idempotencyKey },
      select: { transferId: true, requestHash: true },
    });
    if (prior) {
      if (prior.transferId !== id || prior.requestHash !== hash) {
        throw keyReused();
      }
      return {
        transfer: await this.get(businessId, id, actor.role),
        idempotentReplay: true,
      };
    }
    const head = await this.load(this.prisma, businessId, id);
    this.assertSide(head, businessId, 'destination');
    assertStatus(head.status, STOCK_TRANSFER_RECEIVABLE);
    // Still one entity on one GSTIN, both covered: an outlet sold to another
    // owner or moved out of the brand never writes into this document.
    const partners = await this.partners(
      this.prisma,
      businessId,
      head.businessId,
    );
    await this.assertCovered([partners.acting, partners.other]);

    const now = new Map<string, { received: Decimal; damaged: Decimal }>();
    for (const l of dto.lines) {
      const received = parseQtyBase(l.qtyReceived, { allowZero: true });
      const damaged = parseQtyBase(l.qtyDamaged ?? 0, { allowZero: true });
      if (
        !received ||
        !damaged ||
        now.has(l.lineId) ||
        !head.lines.some((x) => x.id === l.lineId)
      ) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_LINE_INVALID',
          message:
            'A line isn’t on this transfer, or is in the list twice. Reload it.',
          details: {
            lineId: l.lineId,
            reason: received && damaged ? 'line' : 'qty',
          },
        });
      }
      now.set(l.lineId, { received, damaged });
    }
    const anything = [...now.values()].some(
      (q) => !q.received.isZero() || !q.damaged.isZero(),
    );
    if (!anything && !dto.close) {
      throw new UnprocessableEntityException({
        code: 'TRANSFER_LINE_INVALID',
        message:
          'Enter what arrived, or close the transfer if nothing more is coming.',
        details: { reason: 'nothing_received' },
      });
    }

    // Place every line that gets good pieces now at a stock item here.
    const needing = head.lines.filter(
      (l) => !(now.get(l.id)?.received ?? ZERO).isZero(),
    );
    const placed = await this.placeLines(businessId, needing, actor.userId);

    const flags = await loadInventoryFlags(this.prisma, businessId);
    const result = await this.prisma
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "stock_transfers" WHERE "id" = ${id} AND "to_business_id" = ${businessId} FOR UPDATE`;
        const fresh = await tx.stockTransfer.findFirst({
          where: { id, toBusinessId: businessId },
          include: { lines: { orderBy: { lineNo: 'asc' } } },
        });
        if (!fresh) throw statusChanged();
        // A double tap waited on the lock behind its twin: replay it.
        const twin = await tx.stockTransferReceipt.findFirst({
          where: { businessId, idempotencyKey: dto.idempotencyKey },
          select: { transferId: true, requestHash: true },
        });
        if (twin) {
          if (twin.transferId !== id || twin.requestHash !== hash) {
            throw keyReused();
          }
          return { stockStates: [] as never[], replay: true };
        }
        assertStatus(fresh.status, STOCK_TRANSFER_RECEIVABLE);
        for (const l of fresh.lines) {
          const q = now.get(l.id);
          // Placed before the lock: refuse if an earlier receive chose
          // another stock item meanwhile.
          if (
            q &&
            !q.received.isZero() &&
            l.toItemId &&
            l.toItemId !== placed.get(l.id)
          ) {
            throw statusChanged();
          }
          // Excess is recorded, never unlimited: at most twice what moved.
          const sent = dec(l.qtySentBase ?? 0);
          const cap = sent.gt(l.qtyRequestedBase)
            ? sent
            : dec(l.qtyRequestedBase);
          const accounted = dec(l.qtyReceivedBase)
            .plus(l.qtyDamagedBase)
            .plus(q?.received ?? ZERO)
            .plus(q?.damaged ?? ZERO);
          if (accounted.gt(cap.mul(2))) {
            throw new UnprocessableEntityException({
              code: 'TRANSFER_LINE_INVALID',
              message: `Far more ${l.name} than was sent. Count it again.`,
              details: { lineId: l.id, reason: 'excess_too_large' },
            });
          }
        }

        const movements: MovementInput[] = [];
        for (const l of fresh.lines) {
          const q = now.get(l.id);
          if (!q || q.received.isZero()) continue;
          movements.push({
            inventoryItemId: placed.get(l.id),
            kind: 'transfer_in',
            qtyBase: q.received,
            unitCostBase: dec(l.unitCostBase ?? 0),
            // Blends into the average; not a purchase, so last cost stays.
            keepLastCost: true,
            sourceType: 'transfer_line',
            sourceId: l.id,
            reference: id,
            reason: `Transfer ${fresh.challanNumber ?? ''}`.trim(),
            performedById: actor.userId,
            performedBy: actor.name,
          });
        }
        const posted = await postMovements(tx, businessId, movements);
        const valueOf = new Map(
          posted.map((p) => [p.inventoryItemId, p.value.abs()]),
        );

        const after: Array<{
          id: string;
          sentBase: Decimal;
          receivedBase: Decimal;
          damagedBase: Decimal;
          unitCostBase: Decimal;
          valueReceived: Decimal;
          valueSent: Decimal;
        }> = [];
        const snapshot: Array<Record<string, string | null>> = [];
        let receiptValue = ZERO;
        for (const l of fresh.lines) {
          const q = now.get(l.id) ?? { received: ZERO, damaged: ZERO };
          const toItemId = q.received.isZero() ? l.toItemId : placed.get(l.id);
          const value = q.received.isZero()
            ? ZERO
            : (valueOf.get(toItemId) ?? ZERO);
          receiptValue = receiptValue.plus(value);
          if (now.has(l.id)) {
            await tx.stockTransferLine.updateMany({
              where: {
                id: l.id,
                transferId: id,
                transfer: { toBusinessId: businessId },
              },
              data: {
                qtyReceivedBase: { increment: q.received.toFixed(3) },
                qtyDamagedBase: { increment: q.damaged.toFixed(3) },
                valueReceived: { increment: value.toFixed(2) },
                ...(toItemId && !l.toItemId && { toItemId }),
              },
            });
            snapshot.push({
              lineId: l.id,
              toItemId: toItemId ?? null,
              qtyReceivedBase: q.received.toFixed(3),
              qtyDamagedBase: q.damaged.toFixed(3),
            });
          }
          after.push({
            id: l.id,
            sentBase: dec(l.qtySentBase ?? 0),
            receivedBase: dec(l.qtyReceivedBase).plus(q.received),
            damagedBase: dec(l.qtyDamagedBase).plus(q.damaged),
            unitCostBase: dec(l.unitCostBase ?? 0),
            valueReceived: dec(l.valueReceived).plus(value),
            valueSent: dec(l.valueSent),
          });
        }

        const closes = !!dto.close || allLinesAccounted(after);
        let totals = {
          short: ZERO,
          excess: ZERO,
          damaged: ZERO,
          rounding: ZERO,
        };
        if (closes) {
          const shorts: Decimal[] = [];
          const excesses: Decimal[] = [];
          const damages: Decimal[] = [];
          const roundings: Decimal[] = [];
          for (const l of after) {
            const d = settleLine(l);
            shorts.push(d.shortValue);
            excesses.push(d.excessValue);
            damages.push(d.damagedValue);
            roundings.push(d.roundingValue);
            await tx.stockTransferLine.updateMany({
              where: {
                id: l.id,
                transferId: id,
                transfer: { toBusinessId: businessId },
              },
              data: {
                qtyShortBase: d.shortBase.toFixed(3),
                qtyExcessBase: d.excessBase.toFixed(3),
                valueShort: d.shortValue.toFixed(2),
                valueExcess: d.excessValue.toFixed(2),
                valueDamaged: d.damagedValue.toFixed(2),
                valueRounding: d.roundingValue.toFixed(2),
              },
            });
          }
          totals = {
            short: sumMoney(shorts),
            excess: sumMoney(excesses),
            damaged: sumMoney(damages),
            rounding: sumMoney(roundings),
          };
        }
        const receiptCount = fresh.receiptCount + 1;
        await tx.stockTransferReceipt.create({
          data: {
            businessId,
            transferId: id,
            idempotencyKey: dto.idempotencyKey,
            requestHash: hash,
            closes,
            lines: snapshot as object,
            value: sumMoney([receiptValue]).toFixed(2),
            note: dto.note?.trim() || null,
            receivedBy: actor.userId,
            receivedByName: actor.name,
          },
        });
        const moved = await tx.stockTransfer.updateMany({
          where: {
            id,
            toBusinessId: businessId,
            status: { in: [...STOCK_TRANSFER_RECEIVABLE] },
            receiptCount: fresh.receiptCount,
          },
          data: {
            status: closes ? 'received' : 'partially_received',
            receiptCount,
            valueReceived: sumMoney(after.map((l) => l.valueReceived)).toFixed(
              2,
            ),
            ...(closes && {
              closedAt: new Date(),
              closedBy: actor.userId,
              valueShort: totals.short.toFixed(2),
              valueExcess: totals.excess.toFixed(2),
              valueDamaged: totals.damaged.toFixed(2),
              valueRounding: totals.rounding.toFixed(2),
            }),
          },
        });
        if (moved.count !== 1) throw statusChanged();
        await enqueueAccounting(tx, {
          businessId,
          docType: 'transfer_challan',
          docId: id,
          version: receiptCount,
        });
        await this.audit(tx, businessId, actor, 'inventory.transfer_received', {
          transferId: id,
          challanNumber: fresh.challanNumber,
          fromBusinessId: fresh.businessId,
          receipt: receiptCount,
          closes,
          ...(closes && {
            valueShort: totals.short.toFixed(2),
            valueExcess: totals.excess.toFixed(2),
            valueDamaged: totals.damaged.toFixed(2),
          }),
        });
        const stockStates = await this.availability.recompute(
          tx,
          businessId,
          { inventoryItemIds: movements.map((m) => m.inventoryItemId) },
          flags.settings.lowPortionThreshold,
        );
        return { stockStates, replay: false };
      })
      .catch(async (err: unknown) => {
        if (!isUniqueViolation(err)) throw err;
        // The receipt key landed in a concurrent call: replay it, or refuse.
        const again = await this.prisma.stockTransferReceipt.findFirst({
          where: { businessId, idempotencyKey: dto.idempotencyKey },
          select: { transferId: true, requestHash: true },
        });
        if (again && again.transferId === id && again.requestHash === hash) {
          return { stockStates: [] as never[], replay: true };
        }
        throw again ? keyReused() : statusChanged();
      });
    if (flags.enabled) {
      emitCatalogStockState(this.eventEmitter, businessId, result.stockStates);
    }
    return {
      transfer: await this.get(businessId, id, actor.role),
      ...(result.replay && { idempotentReplay: true }),
    };
  }

  /**
   * The destination's stock item for each line (its own variant link, else
   * the same SKU), checked active, tracked and in the same base unit.
   */
  private async placeLines(
    businessId: string,
    lines: TransferRow['lines'],
    userId: string | null,
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!lines.length) return out;
    const itemIds = [
      ...new Set(
        lines.flatMap((l) => (l.catalogItemId ? [l.catalogItemId] : [])),
      ),
    ];
    const readRecipes = async () =>
      itemIds.length
        ? await this.prisma.recipe.findMany({
            where: {
              businessId,
              menuItemId: { in: itemIds },
              OR: [
                {
                  ownerType: 'catalog_option',
                  optionId: {
                    in: lines.flatMap((l) =>
                      l.variantId ? [l.variantId] : [],
                    ),
                  },
                },
                { ownerType: 'catalog_item', optionId: null },
              ],
            },
            select: {
              ownerType: true,
              menuItemId: true,
              optionId: true,
              lines: { select: { inventoryItemId: true } },
            },
          })
        : [];
    let recipes = await readRecipes();
    // RX-39: a brand variant without a stock link at the destination gets
    // its stock item + recipe first (this receive is its first stock touch
    // here); a line an earlier receive placed is left alone.
    const unlinked = refsWithoutLink(
      lines.flatMap((l) =>
        l.catalogItemId && !l.toItemId
          ? [{ catalogItemId: l.catalogItemId, variantId: l.variantId }]
          : [],
      ),
      recipes,
    );
    if (unlinked.length) {
      const made = await ensureBrandVariantStock(
        this.prisma,
        businessId,
        unlinked,
        userId,
      );
      if (made.linked) recipes = await readRecipes();
    }
    const linked = recipes.flatMap((r) =>
      r.lines.map((l) => l.inventoryItemId),
    );
    const known = lines.flatMap((l) => (l.toItemId ? [l.toItemId] : []));
    const items = await this.prisma.inventoryItem.findMany({
      where: {
        businessId,
        OR: [
          { id: { in: [...new Set([...linked, ...known])] } },
          ...lines.map((l) => ({
            sku: { equals: l.sku, mode: 'insensitive' as const },
          })),
        ],
      },
      select: {
        id: true,
        sku: true,
        baseUnit: true,
        isActive: true,
        trackStock: true,
      },
    });
    const placed = placeAtDestination(
      lines.map((l) => ({
        lineId: l.id,
        sku: l.sku,
        name: l.name,
        catalogItemId: l.catalogItemId,
        variantId: l.variantId,
        toItemId: l.toItemId,
      })),
      recipes,
      items,
    );
    const byId = new Map(items.map((i) => [i.id, i]));
    const taken = new Set<string>();
    for (const l of lines) {
      const id = placed.get(l.id);
      const item = id ? byId.get(id) : undefined;
      if (!item || !item.isActive || !item.trackStock) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_LINE_NO_STOCK_LINK',
          message: `${l.name} has no stock item here. Link it, or add a stock item with SKU ${l.sku}, then receive again.`,
          details: { lineId: l.id, sku: l.sku, item: l.name },
        });
      }
      if (item.baseUnit !== l.baseUnit) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_UNIT_MISMATCH',
          message: `${l.name} is counted in ${item.baseUnit} here but in ${l.baseUnit} at the sending outlet. Fix one of the stock items first.`,
          details: {
            lineId: l.id,
            sourceUnit: l.baseUnit,
            destinationUnit: item.baseUnit,
          },
        });
      }
      if (taken.has(item.id)) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_LINE_INVALID',
          message: `${l.name} lands on the same stock item here as another line. Receive one of them at a time.`,
          details: { lineId: l.id, reason: 'same_destination_item' },
        });
      }
      taken.add(item.id);
      out.set(l.id, item.id);
    }
    return out;
  }

  // ── Documents ──────────────────────────────────────────────────────

  /** The challan's paper data (either side, once dispatched). */
  private async documentInput(
    businessId: string,
    id: string,
  ): Promise<{ row: TransferRow; input: TransferDocInput }> {
    const row = await this.load(this.prisma, businessId, id);
    if (!row.challanNumber || !row.challanDate || !row.dispatchedAt) {
      throw new ConflictException({
        code: 'TRANSFER_WRONG_STATUS',
        message:
          'The delivery challan is made when the transfer is dispatched.',
        details: { status: row.status },
      });
    }
    const outlets = await this.outlets(this.prisma, [
      row.businessId,
      row.toBusinessId,
    ]);
    const party = (oid: string): TransferDocParty => {
      const o = outlets.get(oid);
      const a = addressPartsOf(o?.address);
      return {
        name: o?.name ?? '',
        addressLines: a.lines,
        gstin: o?.gstin ?? null,
        stateCode: o?.gstin ? o.gstin.slice(0, 2) : null,
        pin: a.pin,
        place: a.place,
      };
    };
    return {
      row,
      input: {
        challanNumber: row.challanNumber,
        challanDate: row.challanDate.toISOString().slice(0, 10),
        consigner: party(row.businessId),
        consignee: party(row.toBusinessId),
        lines: row.lines.map((l) => ({
          lineNo: l.lineNo,
          name: l.name,
          sku: l.sku,
          hsnCode: l.hsnCode,
          baseUnit: l.baseUnit,
          qtySent: (l.qtySentBase ?? ZERO).toFixed(3),
          unitCost: (l.unitCostBase ?? ZERO).toFixed(6),
          value: l.valueSent.toFixed(2),
        })),
        value: row.valueSent.toFixed(2),
        currency: outlets.get(row.businessId)?.currency ?? 'INR',
        note: row.note,
        renderedAt: row.dispatchedAt,
      },
    };
  }

  /** The delivery challan PDF (Rule 55). */
  async challanPdf(
    businessId: string,
    id: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const { input } = await this.documentInput(businessId, id);
    const buffer = await this.pdf.render(transferChallanPdfDoc(input));
    return {
      buffer,
      filename: `${input.challanNumber.replace(/[^A-Za-z0-9-]/g, '-')}.pdf`,
    };
  }

  /**
   * RX-25 seam: a dispatched transfer's challan as an e-way bill source
   * (`sourceKind: 'transfer'`, `CHL`, own use). The source outlet's only.
   */
  async ewbSourceOf(
    businessId: string,
    id: string,
  ): Promise<TransferEwbSource> {
    const { row, input } = await this.documentInput(businessId, id);
    if (row.businessId !== businessId) {
      throw new ForbiddenException({
        code: 'TRANSFER_WRONG_SIDE',
        message: 'The sending outlet makes the e-way bill.',
        details: { side: 'destination' },
      });
    }
    return transferEwbSource(id, input);
  }

  // ── Helpers ────────────────────────────────────────────────────────

  private assertSide(
    row: Pick<TransferRow, 'businessId' | 'toBusinessId'>,
    businessId: string,
    need: StockTransferSide,
  ): void {
    const side: StockTransferSide =
      row.businessId === businessId ? 'source' : 'destination';
    if (side !== need) {
      throw new ForbiddenException({
        code: 'TRANSFER_WRONG_SIDE',
        message:
          need === 'source'
            ? 'Only the sending outlet approves and dispatches a transfer.'
            : 'Only the receiving outlet receives a transfer.',
        details: { side },
      });
    }
  }

  private async audit(
    tx: Pick<Tx, 'auditLog'>,
    businessId: string,
    actor: InventoryActor,
    action: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        businessId,
        userId: actor.userId,
        action,
        resource: 'stock_transfer',
        resourceId:
          typeof details.transferId === 'string' ? details.transferId : '',
        details: details as object,
        ipAddress: actor.context?.ipAddress,
        userAgent: actor.context?.userAgent,
      },
    });
  }
}

function assertStatus(
  status: string,
  allowed: readonly StockTransferStatus[],
): void {
  if (!(allowed as readonly string[]).includes(status)) {
    throw new ConflictException({
      code: 'TRANSFER_WRONG_STATUS',
      message: `This transfer is ${status.replace('_', ' ')}. That can’t be done now.`,
      details: { status },
    });
  }
}

function statusChanged(): ConflictException {
  return new ConflictException({
    code: 'TRANSFER_WRONG_STATUS',
    message: 'This transfer changed while you were working on it. Reload it.',
    details: { status: 'changed' },
  });
}

function keyReused(): ConflictException {
  return new ConflictException({
    code: 'IDEMPOTENCY_KEY_REUSED',
    message:
      'This key was already used for a different request. Start again with a new one.',
  });
}
