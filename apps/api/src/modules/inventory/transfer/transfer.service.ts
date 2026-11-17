import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import {
  businessKindOf,
  canSeeStockCost,
  registeredGstinOf,
  STOCK_TRANSFER_CANCELLABLE,
  STOCK_TRANSFER_RECEIVABLE,
  inventorySettingsOf,
  transferDocumentKind,
  transferPartnerRefusal,
  transferReadiness,
  transferSupplyType,
  transferVariantKey,
  variantLabel,
  type StockTransferSide,
  type TransferPartnerBlock,
  type TransferReadiness,
  type StockTransferStatus,
  type TransferInvoiceValuation,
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
  linkableBrandVariants,
  refsWithoutLink,
} from '../variant-stock-link';
import { InventoryService, type InventoryActor } from '../inventory.service';
import type {
  CancelTransferDto,
  CreateTransferDto,
  DispatchTransferDto,
  ReceiveTransferDto,
  StockElsewhereResponseDto,
  StockTransferDto,
  TransferActionDto,
  TransferLineDto,
  TransferInvoiceDto,
  TransferInwardRowDto,
  TransferPartnersResponseDto,
  TransferUnreadyLineDto,
} from '../dto/transfer.dto';
import {
  allLinesAccounted,
  lineDiscrepancy,
  settleLine,
  parseQtyBase,
  sumMoney,
} from './transfer-math';
import {
  findStockRecipe,
  hsnOf,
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
  isGstRate,
  transferCreditLine,
  transferLineHeads,
  transferLineRate,
  transferTaxableValue,
  transferTaxTotals,
  type TransferTaxLine,
} from './transfer-tax';
import {
  addressPartsOf,
  transferChallanPdfDoc,
  transferEwbSource,
  transferTaxDocPdf,
  type TransferDocInput,
  type TransferTaxDocInput,
  type TransferDocParty,
  type TransferEwbSource,
} from './transfer-documents';

/**
 * RX-51: options for `create` when another document makes the transfer (a
 * central PO's allocation). `inTx` runs inside the transfer's own
 * transaction, after it is written, with each line's number and source
 * stock item: the caller writes its link rows there (or throws to roll the
 * transfer back). Not called on an idempotent replay.
 */
export interface TransferCreateOptions {
  inTx?: (
    tx: Prisma.TransactionClient,
    transferId: string,
    lines: ReadonlyArray<{ lineNo: number; fromItemId: string }>,
  ) => Promise<void>;
}

/** What the service reads about each outlet of a transfer. */
interface Outlet extends TransferPartyFacts {
  name: string;
  settings: unknown;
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
          settings: r.settings,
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
          details: { outlet: other.name, reason: 'needs_sale' },
        });
      case 'needs_gstin':
        throw new ConflictException({
          code: 'TRANSFER_NEEDS_GSTIN',
          message:
            'Only one of these outlets has a GSTIN. Add the other one’s GSTIN in Settings › Tax, then the transfer can go on a tax invoice.',
          details: { outlet: other.name, reason: 'needs_gstin' },
        });
      case 'inactive':
        throw new ConflictException({
          code: 'TRANSFER_PARTNER_INACTIVE',
          message: 'That outlet is closed or closing, so it can’t move stock.',
          details: { outlet: other.name, reason: 'inactive' },
        });
      default:
        throw new NotFoundException({
          code: 'TRANSFER_PARTNER_NOT_FOUND',
          message: 'That outlet wasn’t found.',
        });
    }
  }

  /**
   * RX-36: `stock-transfers` needs HQ coverage on BOTH outlets
   * (`outletCoverage`, batched). Pricing v4: a same-owner company outlet is
   * covered from Growth (`company`), a franchisee outlet only on Enterprise
   * (`franchise`). A lapsed (grace) outlet is read-only here, as for HQ
   * writes.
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
    const invoice = row.documentKind === 'invoice' && !!row.invoiceNumber;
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
      onHand: null,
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
      ...TransferService.lineTax(l, invoice, money),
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
      documentKind: row.documentKind,
      invoice: invoice ? TransferService.invoiceView(row, side, money) : null,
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

  private static lineTax(
    l: TransferRow['lines'][number],
    invoice: boolean,
    money: (v: Prisma.Decimal | null) => string | null,
  ): Pick<
    TransferLineDto,
    'gstRate' | 'taxableValue' | 'cgst' | 'sgst' | 'igst' | 'creditTaxable'
  > {
    if (!invoice) {
      return {
        gstRate: null,
        taxableValue: null,
        cgst: null,
        sgst: null,
        igst: null,
        creditTaxable: null,
      };
    }
    return {
      gstRate: money(l.gstRate),
      taxableValue: money(l.taxableValue),
      cgst: money(l.cgstAmount),
      sgst: money(l.sgstAmount),
      igst: money(l.igstAmount),
      creditTaxable: money(l.cnTaxable),
    };
  }

  /** RX-11: the invoice block (amounts through `money`, i.e. cost roles). */
  private static invoiceView(
    row: ViewRow,
    side: StockTransferSide,
    money: (v: Prisma.Decimal | null) => string | null,
  ): TransferInvoiceDto {
    const due = row.creditNoteTotal.gt(0);
    const itcTotal = row.itcCgst.plus(row.itcSgst).plus(row.itcIgst);
    return {
      number: row.invoiceNumber ?? '',
      date: row.invoiceDate ? row.invoiceDate.toISOString().slice(0, 10) : '',
      valuation: row.valuation ?? 'wac',
      supplyType: row.supplyType ?? 'inter',
      placeOfSupply: row.placeOfSupply,
      sellerGstin: row.gstin ?? '',
      buyerGstin: row.toGstin ?? '',
      taxableValue: money(row.taxableValue),
      cgst: money(row.cgstAmount),
      sgst: money(row.sgstAmount),
      igst: money(row.igstAmount),
      total: money(row.invoiceTotal),
      creditNote: {
        due,
        number: row.creditNoteNumber,
        date: row.creditNoteDate
          ? row.creditNoteDate.toISOString().slice(0, 10)
          : null,
        taxableValue: due ? money(row.creditNoteTaxable) : null,
        cgst: due ? money(row.creditNoteCgst) : null,
        sgst: due ? money(row.creditNoteSgst) : null,
        igst: due ? money(row.creditNoteIgst) : null,
        total: due ? money(row.creditNoteTotal) : null,
      },
      itc:
        side === 'destination'
          ? {
              cgst: money(row.itcCgst),
              sgst: money(row.itcSgst),
              igst: money(row.itcIgst),
              total: money(itcTotal),
              bookedAt: row.itcBookedAt?.toISOString() ?? null,
            }
          : null,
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
    const dto = TransferService.view(
      row,
      businessId,
      outlets,
      canSeeStockCost(role),
    );
    const onHand = await this.sourceOnHand(businessId, row);
    if (onHand) {
      const itemOf = new Map(row.lines.map((l) => [l.id, l.fromItemId]));
      for (const l of dto.lines) {
        l.onHand = fixed3(onHand.get(itemOf.get(l.id) ?? '') ?? null);
      }
    }
    return dto;
  }

  /**
   * CQ-24: what the source holds of each line while it decides what to
   * send (requested / approved), so approve and dispatch show it. The
   * source's own rows only; quantities, no cost. Undefined otherwise.
   */
  private async sourceOnHand(
    businessId: string,
    row: TransferRow,
  ): Promise<Map<string, Prisma.Decimal> | undefined> {
    if (
      row.businessId !== businessId ||
      (row.status !== 'requested' && row.status !== 'approved')
    ) {
      return undefined;
    }
    const items = await this.prisma.inventoryItem.findMany({
      where: {
        businessId,
        id: { in: [...new Set(row.lines.map((l) => l.fromItemId))] },
      },
      select: { id: true, stockBase: true },
    });
    return new Map(items.map((i) => [i.id, i.stockBase]));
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
   * The outlets this one may move stock with (same brand, company outlets
   * and warehouses, or same owner on the same side): on a delivery challan
   * (one GSTIN, or both unregistered) or a transfer invoice (two GSTINs of
   * the entity, RX-11). Names and kinds only (the "stock elsewhere" read
   * with quantities is RX-10).
   *
   * CQ-24: an outlet of the same business that can't take part is listed in
   * `blocked` with why (`TransferPartnerBlock`) and whether the fix is here,
   * instead of silently missing. Another owner's franchisee outlet is never
   * listed (a sale between businesses, and not ours to name).
   */
  async partnersOf(businessId: string): Promise<TransferPartnersResponseDto> {
    const acting = (await this.outlets(this.prisma, [businessId])).get(
      businessId,
    );
    if (!acting) throw new NotFoundException('Business not found');
    const siblings = await this.siblings(acting, { includeInactive: true });
    const partners = siblings.filter((o) => !transferPartnerRefusal(acting, o));
    const usable = await this.partnerUsability(partners);
    const blockedRow = (o: Outlet, reason: TransferPartnerBlock) => ({
      id: o.id,
      name: o.name,
      kind: o.kind,
      reason,
      fixHere: reason === 'needs_gstin' && !acting.gstin,
    });
    return {
      partners: partners
        .filter((o) => !usable.has(o.id))
        .map((o) => ({
          id: o.id,
          name: o.name,
          kind: o.kind,
          document: transferDocumentKind(acting, o),
        })),
      blocked: [
        ...siblings.flatMap((o) => {
          const reason = listedRefusal(acting, o);
          return reason ? [blockedRow(o, reason)] : [];
        }),
        ...partners.flatMap((o) => {
          const reason = usable.get(o.id);
          return reason ? [blockedRow(o, reason)] : [];
        }),
      ],
    };
  }

  /**
   * CQ-24: refuse a partner `partnersOf` lists as blocked for plan or
   * toggle reasons (`partnerUsability`, the same rule): an outlet with stock
   * transfers off can't open the transfer to receive (or send) it, so the
   * goods would wait in transit. 422 `TRANSFER_PARTNER_BLOCKED`.
   */
  private async assertPartnerUsable(other: Outlet): Promise<void> {
    const reason = (await this.partnerUsability([other])).get(other.id);
    if (reason) throw partnerBlocked(other.name, reason);
  }

  /**
   * Why each partner can't move stock yet beyond the partner rule: not
   * covered (`assertCovered` refuses it: Growth+ for a company outlet,
   * Enterprise for a franchisee), or the
   * `stock-transfers` toggle off there (it couldn't open the transfer to
   * receive it). Cross-tenant reads of plan state only.
   */
  private async partnerUsability(
    outlets: readonly Outlet[],
  ): Promise<Map<string, TransferPartnerBlock>> {
    const out = new Map<string, TransferPartnerBlock>();
    if (!outlets.length) return out;
    await TenantContext.runCrossTenant(async () => {
      const coverage = await outletCoverage(
        this.prisma,
        outlets.map((o) => o.id),
      );
      const covered = outlets.filter((o) => {
        const ok = coverage.get(o.id)?.state === 'covered';
        if (!ok) out.set(o.id, 'uncovered');
        return ok;
      });
      // The plan side is the coverage above (RX-36); here only the toggle.
      const toggles = covered.length
        ? await this.prisma.business.findMany({
            where: { id: { in: covered.map((o) => o.id) } },
            select: { id: true, enabledFeatures: true },
          })
        : [];
      for (const t of toggles) {
        if (!(t.enabledFeatures ?? []).includes('stock-transfers')) {
          out.set(t.id, 'feature_off');
        }
      }
    });
    return out;
  }

  /**
   * The acting outlet's active, not-closing siblings (every one with
   * `includeInactive`): same brand or same owner (one cross-tenant read, names and facts only). Callers apply the
   * partner rule; nothing here is a caller-supplied id.
   */
  private async siblings(
    acting: Outlet,
    opts: { includeInactive?: boolean } = {},
  ): Promise<Outlet[]> {
    const rows = await TenantContext.runCrossTenant(() =>
      this.prisma.business.findMany({
        where: {
          id: { not: acting.id },
          ...(!opts.includeInactive && {
            status: 'active',
            closingRequestedAt: null,
          }),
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
   * siblings (`elsewhereOutlets`: the same entity, active, covered (Growth+
   * for one owner, Enterprise for a franchisee) or in grace), quantities
   * only. The product is resolved here first (a catalog variant's stock link and SKU, or this outlet's stock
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
          byInvoice: o.byInvoice,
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
    opts: TransferCreateOptions = {},
  ): Promise<{
    transfer: StockTransferDto;
    idempotentReplay?: boolean;
    unplaceable?: TransferUnreadyLineDto[];
  }> {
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
    await this.assertPartnerUsable(other);
    // CQ-24: asking for stock names this outlet's own catalog products; the
    // sender may not carry them (a local item), so each is also known here
    // by SKU, read in this outlet's own scope before the sender's read.
    const asked = await this.askedProducts(businessId, sourceId, dto);
    const lines = await this.asSource(businessId, sourceId, () =>
      // RX-39: only the source links its own brand variants (a destination
      // asking never writes rows into the partner outlet).
      this.resolveSourceLines(sourceId, dto, {
        link: sourceId === businessId,
        userId: actor.userId,
        asked,
        sourceName: other.name,
      }),
    );

    const asSource = sourceId === businessId;
    // RX-51: another document's rows go with a transfer only its source makes.
    if (opts.inTx && !asSource) {
      throw new ForbiddenException({
        code: 'TRANSFER_WRONG_SIDE',
        message:
          'Only the source outlet makes a transfer for another document.',
        details: { side: 'destination' },
      });
    }
    try {
      const id = await this.prisma.$transaction(async (tx) => {
        const created = await tx.stockTransfer.create({
          data: {
            businessId: sourceId,
            toBusinessId: destId,
            status: asSource ? 'approved' : 'requested',
            // RX-11: the paper it will travel on (decided again at dispatch).
            documentKind: transferDocumentKind(acting, other),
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
        // RX-51: the caller's own rows for this transfer, same transaction.
        if (opts.inTx) {
          await opts.inTx(
            tx,
            created.id,
            lines.map((l, i) => ({ lineNo: i + 1, fromItemId: l.fromItemId })),
          );
        }
        return created.id;
      });
      const transfer = await this.get(businessId, id, actor.role);
      return {
        transfer,
        unplaceable: await this.unplaceableWarning(
          businessId,
          destId,
          transfer,
        ),
      };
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

  /**
   * CQ-24: the new transfer's lines that wouldn't land at the destination
   * as things stand (a warning at create; dispatch refuses them). Read only,
   * after the commit; a failed read never fails the create.
   */
  private async unplaceableWarning(
    actingId: string,
    destId: string,
    transfer: StockTransferDto,
  ): Promise<TransferUnreadyLineDto[]> {
    try {
      const r = await this.destinationReadiness(
        actingId,
        destId,
        transfer.lines.map((l) => ({ ...l, toItemId: null })),
      );
      return r.unready.map((l) => ({
        lineId: l.lineId,
        name: l.name,
        sku: l.sku,
        reason: l.state,
      }));
    } catch (err) {
      this.logger.warn(
        `transfer readiness ${transfer.id}: ${(err as Error).message}`,
      );
      return [];
    }
  }

  /**
   * CQ-24: the products a destination asks for, as it knows them (its own
   * catalog, read in its own scope): name and SKU (its variant's stock
   * item's SKU, else the variant's, else the item's), by line index.
   */
  private async askedProducts(
    businessId: string,
    sourceId: string,
    dto: CreateTransferDto,
  ): Promise<Map<number, AskedProduct> | null> {
    if (businessId === sourceId) return null;
    const out = new Map<number, AskedProduct>();
    const refs = dto.lines.flatMap((l, index) =>
      l.catalogItemId
        ? [{ index, itemId: l.catalogItemId, variantId: l.variantId ?? null }]
        : [],
    );
    if (!refs.length) return out;
    const itemIds = [...new Set(refs.map((r) => r.itemId))];
    const menu = await readPricingMenu(this.prisma, businessId, itemIds, 0);
    const items = new Map(
      menu.items.map((i) => [
        i.id,
        i as unknown as TransferCatalogItem & { sku?: string | null },
      ]),
    );
    const recipes = await this.prisma.recipe.findMany({
      where: {
        businessId,
        menuItemId: { in: itemIds },
        ownerType: { in: ['catalog_option', 'catalog_item'] },
      },
      select: {
        ownerType: true,
        menuItemId: true,
        optionId: true,
        lines: { select: { inventoryItemId: true } },
      },
      take: 2000,
    });
    const linkOf = (r: (typeof refs)[number]) =>
      stockLinkOf(findStockRecipe(recipes, r.itemId, r.variantId));
    const linkedIds = [
      ...new Set(refs.flatMap((r) => linkOf(r) ?? [])),
    ] as string[];
    const stock = linkedIds.length
      ? await this.prisma.inventoryItem.findMany({
          where: { businessId, id: { in: linkedIds } },
          select: { id: true, sku: true },
        })
      : [];
    const skuOf = new Map(stock.map((i) => [i.id, i.sku]));
    for (const r of refs) {
      const cat = items.get(r.itemId);
      const linked = linkOf(r);
      if (cat)
        out.set(
          r.index,
          askedProduct(cat, r.variantId, linked && skuOf.get(linked)),
        );
    }
    return out;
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
    opts: {
      link: boolean;
      userId: string | null;
      /** CQ-24: the asking destination's view of its catalog lines. */
      asked?: ReadonlyMap<number, { name: string; sku: string | null }> | null;
      sourceName?: string;
    },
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
    let catalogRefs = parsed
      .filter((l) => l.catalogItemId)
      .map((l) => ({
        index: l.index,
        catalogItemId: l.catalogItemId,
        variantId: l.variantId ?? null,
      }));
    let resolved = new Map<number, ResolvedCatalogLine>();
    // CQ-24: lines the source resolves by SKU (asked-for products it
    // doesn't carry in its catalog): line index → its stock item.
    const bySku = new Map<number, string>();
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
      if (opts.asked) {
        const foreign = catalogRefs.filter(
          (r) => !carriesProduct(menu.items, r),
        );
        if (foreign.length) {
          for (const [index, id] of await this.sourceItemsBySku(
            sourceId,
            foreign.map((r) => r.index),
            opts.asked,
            opts.sourceName ?? '',
          )) {
            bySku.set(index, id);
          }
          catalogRefs = catalogRefs.filter((r) => !bySku.has(r.index));
        }
      }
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
      bySku.get(l.index) ??
      (l.catalogItemId
        ? resolved.get(l.index).inventoryItemId
        : l.inventoryItemId);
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
      // A line found by SKU keeps the asker's catalog ids: the receive
      // places it there through its own link (the sender has none).
      const askedFor = bySku.has(l.index);
      return {
        fromItemId: id,
        catalogItemId: askedFor
          ? (l.catalogItemId ?? null)
          : (cat?.catalogItemId ?? null),
        variantId: askedFor ? (l.variantId ?? null) : (cat?.variantId ?? null),
        sku: item.sku,
        name: cat?.description ?? opts.asked?.get(l.index)?.name ?? item.name,
        hsnCode: cat?.hsn ?? null,
        baseUnit: item.baseUnit,
        qtyBase: l.qtyBase,
      };
    });
  }

  /**
   * CQ-24: the source's active stock item for each asked line it doesn't
   * carry in its catalog, by the asker's SKU (case-insensitive), or 422
   * `TRANSFER_SOURCE_NO_ITEM` naming the product and the sender. Runs in
   * the caller's (source) read scope.
   */
  private async sourceItemsBySku(
    sourceId: string,
    indexes: readonly number[],
    asked: ReadonlyMap<number, { name: string; sku: string | null }>,
    sourceName: string,
  ): Promise<Map<number, string>> {
    const skus = askedSkus(indexes, asked);
    const items = skus.length
      ? await this.prisma.inventoryItem.findMany({
          where: {
            businessId: sourceId,
            isActive: true,
            OR: skus.map((sku) => ({
              sku: { equals: sku, mode: 'insensitive' as const },
            })),
          },
          select: { id: true, sku: true },
          orderBy: { id: 'asc' },
        })
      : [];
    const bySku = firstBySku(items);
    const out = new Map<number, string>();
    for (const index of indexes) {
      const a = asked.get(index);
      const id = bySku.get((a?.sku ?? '').trim().toLowerCase());
      if (!id) throw sourceHasNoItem(index, a, sourceName);
      out.set(index, id);
    }
    return out;
  }

  /**
   * RX-11: what a transfer invoice needs before the dispatch transaction:
   * the source's valuation setting and default GST rate, and per sent line
   * its HSN (the product's, else the dispatch line's; 422 when neither) and
   * what its rate is decided from: the product's own rate (through the rate
   * rules) when it has one, else an explicit dispatch rate, else the
   * business default through the rules. A dispatch rate never overrides a
   * product's own rate; one that is used is recorded in the audit row. The
   * ₹ come later, from the ledger.
   */
  private async invoicePlan(
    businessId: string,
    lines: TransferRow['lines'],
    sendQty: ReadonlyMap<string, Decimal>,
    dto: DispatchTransferDto,
  ): Promise<{
    valuation: TransferInvoiceValuation;
    defaultTaxRate: number;
    lines: Map<
      string,
      {
        hsn: string;
        explicitRate: number | null;
        customTaxRate: number | null;
        taxCategory: string | null;
      }
    >;
  }> {
    const biz = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });
    if (!biz) throw new NotFoundException('Business not found');
    const tax = ((biz.settings as Record<string, unknown> | null)?.tax ??
      {}) as { defaultTaxRate?: unknown };
    const rate = Number(tax.defaultTaxRate);
    const defaultTaxRate =
      Number.isFinite(rate) && rate >= 0 && rate <= 100 ? rate : 0;
    const sent = lines.filter((l) => !sendQty.get(l.id).isZero());
    const catalogIds = [
      ...new Set(
        sent.flatMap((l) => (l.catalogItemId ? [l.catalogItemId] : [])),
      ),
    ];
    const menu = catalogIds.length
      ? await readPricingMenu(this.prisma, businessId, catalogIds, 0)
      : { items: [] as unknown[] };
    const catalog = new Map(
      (
        menu.items as Array<{
          id: string;
          taxCode?: string | null;
          taxCategory?: string | null;
          customTaxRate?: number | null;
        }>
      ).map((i) => [i.id, i]),
    );
    const byLine = new Map((dto.lines ?? []).map((l) => [l.lineId, l]));
    const out = new Map<
      string,
      {
        hsn: string;
        explicitRate: number | null;
        customTaxRate: number | null;
        taxCategory: string | null;
      }
    >();
    for (const l of sent) {
      const asked = byLine.get(l.id);
      const item = l.catalogItemId ? catalog.get(l.catalogItemId) : undefined;
      const hsn =
        hsnOf(l.hsnCode) ?? hsnOf(item?.taxCode) ?? hsnOf(asked?.hsnCode);
      if (!hsn) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_INVOICE_LINE_INCOMPLETE',
          message: `${l.name} has no HSN code, which a tax invoice needs. Add it to the product, or enter it on the line.`,
          details: { lineId: l.id, item: l.name },
        });
      }
      if (asked?.gstRate != null && !isGstRate(asked.gstRate)) {
        throw new UnprocessableEntityException({
          code: 'TRANSFER_LINE_INVALID',
          message: `${l.name}: pick a notified GST rate.`,
          details: { lineId: l.id, reason: 'gst_rate' },
        });
      }
      out.set(l.id, {
        hsn,
        // A product's own rate wins: the dispatcher can only fill a gap.
        explicitRate:
          typeof item?.customTaxRate === 'number'
            ? null
            : (asked?.gstRate ?? null),
        customTaxRate:
          typeof item?.customTaxRate === 'number' ? item.customTaxRate : null,
        taxCategory: item?.taxCategory ?? null,
      });
    }
    return {
      valuation: inventorySettingsOf(biz.settings).transferInvoiceValuation,
      defaultTaxRate,
      lines: out,
    };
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
    await this.assertPartnerUsable(other);
    const documentKind = transferDocumentKind(acting, other);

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
    // CQ-24: never strand goods in transit: every line sent must land at
    // the destination, or the sender confirms the receiver creates it.
    const createAtDestination = assertDispatchable(
      await this.destinationReadiness(
        businessId,
        head.toBusinessId,
        head.lines.filter((l) => !sendQty.get(l.id).isZero()),
      ),
      other.name,
      !!dto.createAtDestination,
    );

    // RX-11: two GSTINs → a tax invoice. Everything but the ledger's value
    // is read and checked before the transaction (HSN, rates, valuation).
    const plan =
      documentKind === 'invoice'
        ? await this.invoicePlan(businessId, head.lines, sendQty, dto)
        : null;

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
        const day = formatDateOnlyInTz(now, acting.timeZone);
        const dayDate = new Date(`${day}T00:00:00.000Z`);
        const document = await issueGstNoteNumberInTx(
          tx,
          businessId,
          plan ? 'transfer_invoice' : 'delivery_challan',
          now,
        );
        if (!document) throw new NotFoundException('Business not found');
        let invoiceData: Prisma.StockTransferUpdateManyMutationInput = {};
        const chosenRates: Array<{ lineId: string; rate: number }> = [];
        if (plan) {
          // The tax invoice (Schedule I para 2): each line valued from the
          // value its ledger row moved, rated on the invoice date.
          const supply = transferSupplyType(acting.gstin, other.gstin);
          // An uncosted item would leave on the van but not on the invoice:
          // cost it first (the number and every movement roll back).
          for (const [i, l] of head.lines.entries()) {
            if (!sendQty.get(l.id).isZero() && values[i].lte(0)) {
              throw new UnprocessableEntityException({
                code: 'TRANSFER_INVOICE_LINE_INCOMPLETE',
                message: `${l.name} has no cost here, so it can't be valued on a tax invoice. Record its cost first.`,
                details: { lineId: l.id, item: l.name, reason: 'no_cost' },
              });
            }
          }
          const taxLines: TransferTaxLine[] = [];
          for (const [i, l] of head.lines.entries()) {
            const qty = sendQty.get(l.id);
            const p = plan.lines.get(l.id);
            if (qty.isZero() || !p) continue;
            const taxable = transferTaxableValue(values[i], plan.valuation);
            const rate = transferLineRate({
              explicitRate: p.explicitRate,
              customTaxRate: p.customTaxRate,
              defaultTaxRate: plan.defaultTaxRate,
              hsn: p.hsn,
              taxCategory: p.taxCategory,
              quantity: qty,
              taxable,
              invoiceDate: day,
            });
            const heads = transferLineHeads(taxable, rate, supply);
            taxLines.push({ taxable, ...heads });
            if (p.explicitRate != null) {
              chosenRates.push({ lineId: l.id, rate: p.explicitRate });
            }
            await tx.stockTransferLine.updateMany({
              where: { id: l.id, transferId: id, businessId },
              data: {
                hsnCode: p.hsn,
                gstRate: rate.toFixed(2),
                taxableValue: taxable.toFixed(2),
                cgstAmount: heads.cgst.toFixed(2),
                sgstAmount: heads.sgst.toFixed(2),
                igstAmount: heads.igst.toFixed(2),
              },
            });
          }
          const t = transferTaxTotals(taxLines);
          invoiceData = {
            documentKind: 'invoice',
            invoiceNumber: document.number,
            invoiceFinancialYear: document.financialYear,
            invoiceDate: dayDate,
            toGstin: other.gstin,
            valuation: plan.valuation,
            supplyType: supply,
            placeOfSupply: other.gstin.slice(0, 2),
            taxableValue: t.taxable.toFixed(2),
            cgstAmount: t.cgst.toFixed(2),
            sgstAmount: t.sgst.toFixed(2),
            igstAmount: t.igst.toFixed(2),
            invoiceTotal: t.total.toFixed(2),
          };
        }
        const moved = await tx.stockTransfer.updateMany({
          where: { id, businessId, status: 'approved', dispatchKey: null },
          data: {
            status: 'in_transit',
            dispatchKey: dto.idempotencyKey,
            dispatchHash: hash,
            dispatchedBy: actor.userId,
            dispatchedByName: actor.name,
            dispatchedAt: now,
            ...(plan
              ? invoiceData
              : {
                  documentKind: 'challan',
                  challanNumber: document.number,
                  challanFinancialYear: document.financialYear,
                  challanDate: dayDate,
                }),
            gstin: acting.gstin,
            valueSent: sumMoney(values).toFixed(2),
          },
        });
        if (moved.count !== 1) throw statusChanged();
        await enqueueAccounting(tx, {
          businessId,
          docType: plan ? 'transfer_invoice' : 'transfer_challan',
          docId: id,
        });
        await this.audit(
          tx,
          businessId,
          actor,
          'inventory.transfer_dispatched',
          {
            transferId: id,
            ...(plan
              ? {
                  invoiceNumber: document.number,
                  ...(chosenRates.length && { chosenRates }),
                }
              : { challanNumber: document.number }),
            toBusinessId: head.toBusinessId,
            ...linesAudit('createAtDestination', createAtDestination),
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
      // CQ-24: only when set, so earlier receipts keep their fingerprint.
      ...flagWhenSet('createMissing', dto.createMissing),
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
    const { placed, create } = await this.placeLines(
      businessId,
      needing,
      actor.userId,
      { createMissing: !!dto.createMissing },
    );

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
        // CQ-24: the receiver's own new stock items, in this transaction.
        await this.createReceivingItems(tx, businessId, create);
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
            reason:
              `Transfer ${fresh.challanNumber ?? fresh.invoiceNumber ?? ''}`.trim(),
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
          taxable: Decimal;
          gstRate: Decimal;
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
          const damagedBase = dec(l.qtyDamagedBase).plus(q.damaged);
          const unitCostBase = dec(l.unitCostBase ?? 0);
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
                // CQ-24: damage is final per receipt, valued now (close may
                // still move a rounding paisa into it, `settleLine`).
                valueDamaged: damagedValue(damagedBase, unitCostBase).toFixed(
                  2,
                ),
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
            damagedBase,
            unitCostBase,
            valueReceived: dec(l.valueReceived).plus(value),
            valueSent: dec(l.valueSent),
            taxable: dec(l.taxableValue),
            gstRate: dec(l.gstRate),
          });
        }

        const closes = !!dto.close || allLinesAccounted(after);
        let totals = {
          short: ZERO,
          excess: ZERO,
          damaged: ZERO,
          rounding: ZERO,
        };
        // RX-11: an invoice transfer closes with its credit note valued (the
        // short pieces at each line's invoice value) and the destination's
        // input tax credit booked: the invoice's tax less the credit's.
        const invoiced =
          fresh.documentKind === 'invoice' &&
          !!fresh.invoiceNumber &&
          !!fresh.supplyType;
        let invoiceClose: Prisma.StockTransferUpdateManyMutationInput = {};
        if (closes) {
          const shorts: Decimal[] = [];
          const excesses: Decimal[] = [];
          const damages: Decimal[] = [];
          const roundings: Decimal[] = [];
          const credits: TransferTaxLine[] = [];
          for (const l of after) {
            const d = settleLine(l);
            shorts.push(d.shortValue);
            excesses.push(d.excessValue);
            damages.push(d.damagedValue);
            roundings.push(d.roundingValue);
            const credit = invoiced
              ? transferCreditLine({
                  taxable: l.taxable,
                  ratePct: l.gstRate,
                  sentBase: l.sentBase,
                  shortBase: d.shortBase,
                  supply: fresh.supplyType as 'intra' | 'inter',
                })
              : null;
            if (credit) credits.push(credit);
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
                ...(credit && {
                  cnTaxable: credit.taxable.toFixed(2),
                  cnCgst: credit.cgst.toFixed(2),
                  cnSgst: credit.sgst.toFixed(2),
                  cnIgst: credit.igst.toFixed(2),
                }),
              },
            });
          }
          totals = {
            short: sumMoney(shorts),
            excess: sumMoney(excesses),
            damaged: sumMoney(damages),
            rounding: sumMoney(roundings),
          };
          if (invoiced) {
            const c = transferTaxTotals(credits);
            invoiceClose = {
              creditNoteTaxable: c.taxable.toFixed(2),
              creditNoteCgst: c.cgst.toFixed(2),
              creditNoteSgst: c.sgst.toFixed(2),
              creditNoteIgst: c.igst.toFixed(2),
              creditNoteTotal: c.total.toFixed(2),
              itcCgst: dec(fresh.cgstAmount).minus(c.cgst).toFixed(2),
              itcSgst: dec(fresh.sgstAmount).minus(c.sgst).toFixed(2),
              itcIgst: dec(fresh.igstAmount).minus(c.igst).toFixed(2),
              itcBookedAt: new Date(),
            };
          }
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
            // CQ-24: damaged value per receipt; short and excess on close.
            valueDamaged: sumMoney(
              after.map((l) => damagedValue(l.damagedBase, l.unitCostBase)),
            ).toFixed(2),
            ...(closes && {
              closedAt: new Date(),
              closedBy: actor.userId,
              valueShort: totals.short.toFixed(2),
              valueExcess: totals.excess.toFixed(2),
              valueDamaged: totals.damaged.toFixed(2),
              valueRounding: totals.rounding.toFixed(2),
              ...invoiceClose,
            }),
          },
        });
        if (moved.count !== 1) throw statusChanged();
        await enqueueAccounting(tx, {
          businessId,
          docType: invoiced ? 'transfer_invoice' : 'transfer_challan',
          docId: id,
          version: receiptCount,
        });
        await this.audit(tx, businessId, actor, 'inventory.transfer_received', {
          transferId: id,
          challanNumber: fresh.challanNumber,
          invoiceNumber: fresh.invoiceNumber,
          fromBusinessId: fresh.businessId,
          receipt: receiptCount,
          closes,
          ...linesAudit(
            'createdItems',
            create.map((c) => ({
              lineId: c.lineId,
              inventoryItemId: c.id,
              sku: c.sku,
            })),
          ),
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
   * The destination's rows a line is placed with: its stock links for the
   * lines' catalog items and the stock items those links or the lines' SKUs
   * name (archived ones too, so a SKU one holds is never re-created). Plain
   * reads of `destId`'s rows: the caller runs them in that tenant, or
   * cross-tenant after the partner rule.
   */
  private async destinationRows(
    destId: string,
    lines: readonly LineFacts[],
  ): Promise<DestinationRows> {
    const itemIds = [
      ...new Set(
        lines.flatMap((l) => (l.catalogItemId ? [l.catalogItemId] : [])),
      ),
    ];
    const recipes = itemIds.length
      ? await this.prisma.recipe.findMany({
          where: {
            businessId: destId,
            menuItemId: { in: itemIds },
            OR: [
              {
                ownerType: 'catalog_option',
                optionId: {
                  in: lines.flatMap((l) => (l.variantId ? [l.variantId] : [])),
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
    const linked = recipes.flatMap((r) =>
      r.lines.map((l) => l.inventoryItemId),
    );
    const known = lines.flatMap((l) => (l.toItemId ? [l.toItemId] : []));
    const items = await this.prisma.inventoryItem.findMany({
      where: {
        businessId: destId,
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
    return { recipes, items };
  }

  /**
   * CQ-24: whether every line lands at the destination (`transferReadiness`:
   * the receive's own placement, or a brand variant RX-39 links there). The
   * destination's rows are read in its tenant: directly when it is the
   * acting outlet, else cross-tenant, read only, after the caller's partner
   * rule (ids, SKUs, units and flags; no quantities or cost).
   */
  private async destinationReadiness(
    actingId: string,
    destId: string,
    lines: readonly LineFacts[],
  ): Promise<TransferReadiness> {
    if (!lines.length) return { ready: true, lines: [], unready: [] };
    const read = async () => {
      const rows = await this.destinationRows(destId, lines);
      const auto = await linkableBrandVariants(
        this.prisma,
        destId,
        lines.flatMap((l) =>
          l.catalogItemId && l.variantId && !l.toItemId
            ? [{ itemId: l.catalogItemId, variantId: l.variantId }]
            : [],
        ),
      );
      return {
        ...rows,
        autoLinked: new Set(
          auto.map((r) => transferVariantKey(r.itemId, r.variantId)),
        ),
      };
    };
    const facts =
      actingId === destId
        ? await read()
        : await TenantContext.runCrossTenant(read);
    return transferReadiness(
      lines.map((l) => ({
        lineId: l.id,
        sku: l.sku,
        name: l.name,
        catalogItemId: l.catalogItemId,
        variantId: l.variantId,
        toItemId: l.toItemId,
        baseUnit: l.baseUnit,
      })),
      facts,
    );
  }

  /**
   * The destination's stock item for each line (its own variant link, else
   * the same SKU), checked active, tracked and in the same base unit.
   *
   * CQ-24 `createMissing`: a line with no stock item here (and no archived
   * one holding its SKU) gets a new one, made from what the line carries
   * (name, SKU, base unit; the receive's `transfer_in` brings its cost).
   * Only its id is decided here; the receive transaction writes it
   * (`createReceivingItems`), so a refused receive creates nothing.
   */
  private async placeLines(
    businessId: string,
    lines: TransferRow['lines'],
    userId: string | null,
    opts: { createMissing?: boolean } = {},
  ): Promise<{ placed: Map<string, string>; create: NewReceivingItem[] }> {
    const out = new Map<string, string>();
    const create: NewReceivingItem[] = [];
    if (!lines.length) return { placed: out, create };
    let rows = await this.destinationRows(businessId, lines);
    // RX-39: a brand variant without a stock link at the destination gets
    // its stock item + recipe first (this receive is its first stock touch
    // here); a line an earlier receive placed is left alone.
    const unlinked = refsWithoutLink(
      lines.flatMap((l) =>
        l.catalogItemId && !l.toItemId
          ? [{ catalogItemId: l.catalogItemId, variantId: l.variantId }]
          : [],
      ),
      rows.recipes,
    );
    if (unlinked.length) {
      const made = await ensureBrandVariantStock(
        this.prisma,
        businessId,
        unlinked,
        userId,
      );
      if (made.linked) rows = await this.destinationRows(businessId, lines);
    }
    const placed = placeAtDestination(
      lines.map((l) => ({
        lineId: l.id,
        sku: l.sku,
        name: l.name,
        catalogItemId: l.catalogItemId,
        variantId: l.variantId,
        toItemId: l.toItemId,
      })),
      rows.recipes,
      rows.items,
    );
    const byId = new Map(rows.items.map((i) => [i.id, i]));
    const skuHeld = new Set(rows.items.map((i) => i.sku.trim().toLowerCase()));
    const taken = new Set<string>();
    for (const l of lines) {
      const id = placed.get(l.id);
      const item = id ? byId.get(id) : undefined;
      if (!item || !item.isActive || !item.trackStock) {
        const key = l.sku.trim().toLowerCase();
        if (opts.createMissing && !item && key && !skuHeld.has(key)) {
          const made = newReceivingItem(l);
          create.push(made);
          skuHeld.add(key);
          out.set(l.id, made.id);
          continue;
        }
        throw noStockHere(l, !!item || skuHeld.has(key));
      }
      assertPlaceable(l, item, taken);
      taken.add(item.id);
      out.set(l.id, item.id);
    }
    return { placed: out, create };
  }

  /**
   * CQ-24: write the stock items `placeLines` decided to create, in the
   * receive's transaction, at the receiving outlet only (the acting
   * tenant). Re-checked inside it: a SKU taken meanwhile is a 409, and the
   * retry places the line on that item. At 0 on hand and 0 cost: the
   * receive's `transfer_in` brings the stock and its cost.
   */
  private async createReceivingItems(
    tx: Tx,
    businessId: string,
    create: readonly NewReceivingItem[],
  ): Promise<void> {
    if (!create.length) return;
    const held = await tx.inventoryItem.findMany({
      where: {
        businessId,
        OR: create.map((c) => ({
          sku: { equals: c.sku, mode: 'insensitive' as const },
        })),
      },
      select: { sku: true },
    });
    const taken = new Set(held.map((h) => h.sku.trim().toLowerCase()));
    if (create.some((c) => taken.has(c.sku.toLowerCase()))) {
      throw statusChanged();
    }
    await tx.inventoryItem.createMany({
      data: create.map((c) => ({
        id: c.id,
        businessId,
        name: c.name,
        sku: c.sku,
        category: c.baseUnit === 'pc' ? 'Retail' : 'Transfers',
        kind: c.baseUnit === 'pc' ? 'retail' : 'raw',
        baseUnit: c.baseUnit,
        displayUnit: c.displayUnit,
        stockBase: '0',
        parBase: '0',
        avgCostBase: '0',
        trackStock: true,
        gatesAvailability: true,
        restockOnReturn: true,
        isActive: true,
        ...InventoryService.legacyColumns({
          stockBase: ZERO,
          parBase: ZERO,
          avgCostBase: ZERO,
          displayUnit: c.displayUnit,
          isActive: true,
        }),
        transactions: [],
        linkedMenuItems: [],
        alerts: [],
      })),
    });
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
          row.documentKind === 'invoice'
            ? 'This transfer travels on a tax invoice, not a delivery challan.'
            : 'The delivery challan is made when the transfer is dispatched.',
        details: { status: row.status },
      });
    }
    const party = await this.partiesOf(row);
    return {
      row,
      input: {
        challanNumber: row.challanNumber,
        challanDate: row.challanDate.toISOString().slice(0, 10),
        consigner: party(row.businessId, row.gstin),
        consignee: party(row.toBusinessId, row.gstin),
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
        currency: party.currency,
        note: row.note,
        renderedAt: row.dispatchedAt,
      },
    };
  }

  /**
   * The two outlets as printed parties (one cross-tenant read of
   * `businesses`, after `load` proved this outlet is a party). The GSTIN is
   * the one the document was issued with, not today's setting.
   */
  private async partiesOf(
    row: Pick<TransferRow, 'businessId' | 'toBusinessId'>,
  ) {
    const outlets = await this.outlets(this.prisma, [
      row.businessId,
      row.toBusinessId,
    ]);
    const party = (
      oid: string,
      gstin: string | null,
      legalName = false,
    ): TransferDocParty => {
      const o = outlets.get(oid);
      const a = addressPartsOf(o?.address);
      const raw = (o?.settings as { tax?: { legalName?: unknown } } | null)?.tax
        ?.legalName;
      const legal = typeof raw === 'string' ? raw.trim() : '';
      return {
        name: (legalName && legal) || o?.name || '',
        addressLines: a.lines,
        gstin,
        stateCode: gstin ? gstin.slice(0, 2) : null,
        pin: a.pin,
        place: a.place,
      };
    };
    return Object.assign(party, {
      currency: outlets.get(row.businessId)?.currency ?? 'INR',
    });
  }

  /** RX-11: the tax invoice or credit note of an invoice transfer. */
  private async taxDocInput(
    businessId: string,
    id: string,
    kind: 'invoice' | 'credit_note',
  ): Promise<{ row: TransferRow; input: TransferTaxDocInput }> {
    const row = await this.load(this.prisma, businessId, id);
    const number =
      kind === 'invoice' ? row.invoiceNumber : row.creditNoteNumber;
    const date = kind === 'invoice' ? row.invoiceDate : row.creditNoteDate;
    if (
      row.documentKind !== 'invoice' ||
      !number ||
      !date ||
      !row.invoiceDate
    ) {
      throw new ConflictException({
        code: 'TRANSFER_WRONG_STATUS',
        message:
          kind === 'invoice'
            ? 'A tax invoice is made when a transfer to another GSTIN is dispatched.'
            : 'No credit note has been issued for this transfer.',
        details: { status: row.status },
      });
    }
    const party = await this.partiesOf(row);
    const credit = kind === 'credit_note';
    const lines = row.lines
      .filter((l) => (credit ? l.cnTaxable.gt(0) : l.taxableValue.gt(0)))
      .map((l) => ({
        lineNo: l.lineNo,
        name: l.name,
        sku: l.sku,
        hsnCode: l.hsnCode,
        baseUnit: l.baseUnit,
        qty: (credit ? l.qtyShortBase : (l.qtySentBase ?? ZERO)).toFixed(3),
        taxable: (credit ? l.cnTaxable : l.taxableValue).toFixed(2),
        rate: l.gstRate.toFixed(2),
        cgst: (credit ? l.cnCgst : l.cgstAmount).toFixed(2),
        sgst: (credit ? l.cnSgst : l.sgstAmount).toFixed(2),
        igst: (credit ? l.cnIgst : l.igstAmount).toFixed(2),
      }));
    const ymd = (d: Date) => d.toISOString().slice(0, 10);
    return {
      row,
      input: {
        kind,
        number,
        date: ymd(date),
        against: credit
          ? { number: row.invoiceNumber, date: ymd(row.invoiceDate) }
          : null,
        supplier: party(row.businessId, row.gstin, true),
        recipient: party(row.toBusinessId, row.toGstin, true),
        supplyType: row.supplyType === 'intra' ? 'intra' : 'inter',
        placeOfSupply: row.placeOfSupply,
        valuation: row.valuation === 'cost_plus_10' ? 'cost_plus_10' : 'wac',
        lines,
        taxable: (credit ? row.creditNoteTaxable : row.taxableValue).toFixed(2),
        cgst: (credit ? row.creditNoteCgst : row.cgstAmount).toFixed(2),
        sgst: (credit ? row.creditNoteSgst : row.sgstAmount).toFixed(2),
        igst: (credit ? row.creditNoteIgst : row.igstAmount).toFixed(2),
        total: (credit ? row.creditNoteTotal : row.invoiceTotal).toFixed(2),
        currency: party.currency,
        renderedAt:
          (credit ? row.creditNoteIssuedAt : row.dispatchedAt) ?? date,
      },
    };
  }

  /** RX-11: the tax invoice / credit note PDF (either side). */
  async taxDocPdf(
    businessId: string,
    id: string,
    kind: 'invoice' | 'credit_note',
    role?: string | null,
  ): Promise<{ buffer: Buffer; filename: string }> {
    // It prints values: cost roles only (defence in depth beside the route).
    if (role !== undefined) assertCostRole(role);
    const { input } = await this.taxDocInput(businessId, id, kind);
    const buffer = await this.pdf.render(transferTaxDocPdf(input));
    return {
      buffer,
      filename: `${input.number.replace(/[^A-Za-z0-9-]/g, '-')}.pdf`,
    };
  }

  /**
   * RX-11: the source issues the credit note the destination's close valued
   * (the short pieces at their invoice value), numbered from its own
   * `credit_note` series (CGST s.34, Rule 53). Idempotent on its key: the
   * same key replays, another key finds it issued (409).
   */
  async issueCreditNote(
    businessId: string,
    id: string,
    dto: TransferActionDto,
    actor: InventoryActor,
  ): Promise<{ transfer: StockTransferDto; idempotentReplay?: boolean }> {
    const hash = requestFingerprint({ id, creditNote: true });
    const head = await this.load(this.prisma, businessId, id);
    this.assertSide(head, businessId, 'source');
    const replay = (h: {
      creditNoteKey: string | null;
      creditNoteHash: string | null;
    }) => {
      if (h.creditNoteKey !== dto.idempotencyKey) {
        throw new ConflictException({
          code: 'TRANSFER_WRONG_STATUS',
          message: 'The credit note for this transfer is already issued.',
          details: { status: 'credit_note_issued' },
        });
      }
      if (h.creditNoteHash !== hash) throw keyReused();
    };
    if (head.creditNoteNumber) {
      replay(head);
      return {
        transfer: await this.get(businessId, id, actor.role),
        idempotentReplay: true,
      };
    }
    const due =
      head.documentKind === 'invoice' &&
      head.status === 'received' &&
      head.creditNoteTotal.gt(0);
    if (!due) {
      throw new ConflictException({
        code: 'TRANSFER_WRONG_STATUS',
        message:
          'No credit note is due: the receiving outlet hasn’t closed this transfer short.',
        details: { status: 'no_credit_due' },
      });
    }
    const replayed = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "stock_transfers" WHERE "id" = ${id} AND "business_id" = ${businessId} FOR UPDATE`;
      const fresh = await tx.stockTransfer.findFirst({
        where: { id, businessId },
        select: {
          creditNoteNumber: true,
          creditNoteKey: true,
          creditNoteHash: true,
        },
      });
      if (!fresh) throw statusChanged();
      if (fresh.creditNoteNumber) {
        replay(fresh);
        return true;
      }
      const now = new Date();
      const note = await issueGstNoteNumberInTx(
        tx,
        businessId,
        'credit_note',
        now,
      );
      if (!note) throw new NotFoundException('Business not found');
      const biz = await tx.business.findUnique({
        where: { id: businessId },
        select: { timezone: true },
      });
      const tz =
        biz?.timezone && isValidTimeZone(biz.timezone) ? biz.timezone : 'UTC';
      const moved = await tx.stockTransfer.updateMany({
        where: {
          id,
          businessId,
          documentKind: 'invoice',
          status: 'received',
          creditNoteNumber: null,
        },
        data: {
          creditNoteNumber: note.number,
          creditNoteFinancialYear: note.financialYear,
          creditNoteDate: new Date(
            `${formatDateOnlyInTz(now, tz)}T00:00:00.000Z`,
          ),
          creditNoteKey: dto.idempotencyKey,
          creditNoteHash: hash,
          creditNoteIssuedBy: actor.userId,
          creditNoteIssuedAt: now,
        },
      });
      if (moved.count !== 1) throw statusChanged();
      await enqueueAccounting(tx, {
        businessId,
        docType: 'transfer_invoice',
        docId: id,
        version: 2,
      });
      await this.audit(
        tx,
        businessId,
        actor,
        'inventory.transfer_credit_note_issued',
        {
          transferId: id,
          creditNoteNumber: note.number,
          invoiceNumber: head.invoiceNumber,
        },
      );
      return false;
    });
    return {
      transfer: await this.get(businessId, id, actor.role),
      ...(replayed && { idempotentReplay: true }),
    };
  }

  /**
   * RX-11: the transfer invoices this outlet received in a date range (by
   * invoice date), with the input tax credit it booked: the CA's inward
   * list beside the purchase register. GSTINs and outlet names only.
   */
  async inwardRegister(
    businessId: string,
    range: { from: string; to: string },
    role?: string | null,
  ): Promise<TransferInwardRowDto[]> {
    if (role !== undefined) assertCostRole(role);
    const from = new Date(`${range.from}T00:00:00.000Z`);
    const to = new Date(`${range.to}T00:00:00.000Z`);
    if (
      Number.isNaN(from.getTime()) ||
      Number.isNaN(to.getTime()) ||
      from > to ||
      to.getTime() - from.getTime() > 400 * 86_400_000
    ) {
      throw new BadRequestException({
        code: 'TRANSFER_LINE_INVALID',
        message: 'Pick a range of up to 400 days.',
        details: { reason: 'range' },
      });
    }
    const rows = await this.prisma.stockTransfer.findMany({
      where: {
        toBusinessId: businessId,
        documentKind: 'invoice',
        invoiceNumber: { not: null },
        invoiceDate: { gte: from, lte: to },
      },
      orderBy: [{ invoiceDate: 'asc' }, { invoiceNumber: 'asc' }],
      take: 2000,
    });
    const outlets = await this.outlets(
      this.prisma,
      rows.map((r) => r.businessId),
    );
    const f = (v: Prisma.Decimal) => v.toFixed(2);
    return rows.map((r) => ({
      transferId: r.id,
      invoiceNumber: r.invoiceNumber ?? '',
      invoiceDate: r.invoiceDate?.toISOString().slice(0, 10) ?? '',
      supplierName: outlets.get(r.businessId)?.name ?? '',
      supplierGstin: r.gstin ?? '',
      supplyType: r.supplyType ?? '',
      taxableValue: f(r.taxableValue),
      cgst: f(r.cgstAmount),
      sgst: f(r.sgstAmount),
      igst: f(r.igstAmount),
      total: f(r.invoiceTotal),
      creditNoteNumber: r.creditNoteNumber,
      creditNoteTotal: r.creditNoteTotal.gt(0) ? f(r.creditNoteTotal) : null,
      itcCgst: f(r.itcCgst),
      itcSgst: f(r.itcSgst),
      itcIgst: f(r.itcIgst),
      itcBookedAt: r.itcBookedAt?.toISOString() ?? null,
    }));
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
    const head = await this.load(this.prisma, businessId, id);
    if (head.businessId !== businessId) {
      throw new ForbiddenException({
        code: 'TRANSFER_WRONG_SIDE',
        message: 'The sending outlet makes the e-way bill.',
        details: { side: 'destination' },
      });
    }
    if (head.documentKind === 'invoice') {
      const { input } = await this.taxDocInput(businessId, id, 'invoice');
      return transferEwbSource(
        id,
        {
          challanNumber: input.number,
          challanDate: input.date,
          consigner: input.supplier,
          consignee: input.recipient,
          lines: [],
          value: input.total,
        },
        input,
      );
    }
    const { input } = await this.documentInput(businessId, id);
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

function assertCostRole(role: string | null): void {
  if (!canSeeStockCost(role)) {
    throw new ForbiddenException({
      code: 'FORBIDDEN',
      message: 'This shows values at cost, which your role doesn’t see.',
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

/** What placement and readiness read of a transfer line. */
interface LineFacts {
  id: string;
  sku: string;
  name: string;
  catalogItemId: string | null;
  variantId: string | null;
  toItemId: string | null;
  baseUnit: string;
}

interface DestinationRows {
  recipes: Array<{
    ownerType: string;
    menuItemId: string | null;
    optionId: string | null;
    lines: Array<{ inventoryItemId: string }>;
  }>;
  items: Array<{
    id: string;
    sku: string;
    baseUnit: string;
    isActive: boolean;
    trackStock: boolean;
  }>;
}

/** CQ-24: a stock item a receive creates at the destination (`createMissing`). */
interface NewReceivingItem {
  id: string;
  lineId: string;
  name: string;
  sku: string;
  baseUnit: string;
  displayUnit: string;
}

/** The unit a new item is shown in, from its base unit. */
const DISPLAY_UNIT_OF: Readonly<Record<string, string>> = {
  pc: 'piece',
  g: 'kg',
  ml: 'l',
};

function newReceivingItem(l: LineFacts): NewReceivingItem {
  return {
    id: randomUUID(),
    lineId: l.id,
    name: l.name.slice(0, 200),
    sku: l.sku.trim(),
    baseUnit: l.baseUnit,
    displayUnit: DISPLAY_UNIT_OF[l.baseUnit] ?? l.baseUnit,
  };
}

/**
 * 422 `TRANSFER_LINE_NO_STOCK_LINK`: no usable stock item here. `canCreate`
 * tells the client a receive with `createMissing` would make one (false when
 * an archived or untracked item already holds the SKU: restore or fix it).
 */
function noStockHere(
  l: LineFacts,
  skuHeld: boolean,
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'TRANSFER_LINE_NO_STOCK_LINK',
    message: skuHeld
      ? `${l.name}: the stock item with SKU ${l.sku} here is archived or doesn’t track stock. Restore it in Inventory, then receive again.`
      : `${l.name} has no stock item here. Create it here, or add a stock item with SKU ${l.sku}, then receive again.`,
    details: { lineId: l.id, sku: l.sku, item: l.name, canCreate: !skuHeld },
  });
}

/** The placed item is in the line's unit and no other line lands on it. */
function assertPlaceable(
  l: LineFacts,
  item: { id: string; baseUnit: string },
  taken: ReadonlySet<string>,
): void {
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
}

/**
 * CQ-24: refuse a dispatch whose lines can't land at the destination
 * (`TRANSFER_DEST_UNPLACEABLE`), listing them. A line with no stock item
 * there passes when the sender confirmed `createAtDestination` (the
 * receiver creates it on receive); another unit or an untracked item there
 * must be fixed first.
 */
function assertDispatchable(
  readiness: TransferReadiness,
  outlet: string,
  createAtDestination: boolean,
): TransferUnreadyLineDto[] {
  const unready = readiness.unready.map((l) => ({
    lineId: l.lineId,
    name: l.name,
    sku: l.sku,
    reason: l.state,
  }));
  const blocking = unready.filter(
    (l) => !createAtDestination || l.reason !== 'missing',
  );
  if (!blocking.length) return unready;
  const names = blocking
    .slice(0, 3)
    .map((l) => l.name)
    .join(', ');
  throw new UnprocessableEntityException({
    code: 'TRANSFER_DEST_UNPLACEABLE',
    message: `${outlet} has no usable stock item for ${names}${blocking.length > 3 ? ` and ${blocking.length - 3} more` : ''}. Send anyway and let them create it on receipt, or fix it there first.`,
    details: {
      outlet,
      lines: blocking,
      canCreate: blocking.every((l) => l.reason === 'missing'),
    },
  });
}

/**
 * CQ-24: 422 `TRANSFER_SOURCE_NO_ITEM` when asking for stock: the sending
 * outlet has the product neither in its catalog nor as a stock item with
 * its SKU.
 */
function sourceHasNoItem(
  index: number,
  asked: AskedProduct | undefined,
  outlet: string,
): UnprocessableEntityException {
  const item = asked?.name ?? 'This product';
  const sku = asked?.sku ?? null;
  return new UnprocessableEntityException({
    code: 'TRANSFER_SOURCE_NO_ITEM',
    message: `${outlet} has no stock item for ${item}${sku ? ` (SKU ${sku})` : ''}. Ask them to add it, or ask another outlet.`,
    details: { index, item, sku, outlet },
  });
}

/** The value of damaged pieces at the dispatched cost (per row, half-up). */
function damagedValue(damagedBase: Decimal, unitCostBase: Decimal): Decimal {
  return lineDiscrepancy({
    sentBase: damagedBase,
    receivedBase: ZERO,
    damagedBase,
    unitCostBase,
  }).damagedValue;
}

/** Whether the source's catalog has the asked item (and variant). */
function carriesProduct(
  items: ReadonlyArray<{ id: string; variants?: unknown }>,
  ref: { catalogItemId: string; variantId: string | null },
): boolean {
  const item = items.find((i) => i.id === ref.catalogItemId);
  if (!item) return false;
  if (!ref.variantId) return true;
  const variants = (item.variants ?? []) as Array<{ id: string }>;
  return variants.some((v) => v.id === ref.variantId);
}

/**
 * CQ-24: the partner-rule refusals `partnersOf` lists (with why), or null:
 * another GSTIN gap, an inactive outlet, or a sale to the owner's own other
 * entity. Another owner's outlet (a franchisee) is never named.
 */
function listedRefusal(
  acting: TransferPartyFacts,
  other: TransferPartyFacts,
): TransferPartnerBlock | null {
  const refusal = transferPartnerRefusal(acting, other);
  if (refusal === 'needs_gstin' || refusal === 'inactive') return refusal;
  return refusal === 'needs_sale' && other.ownerId === acting.ownerId
    ? 'needs_sale'
    : null;
}

/** CQ-24: an asked product as the asker knows it (name, SKU). */
interface AskedProduct {
  name: string;
  sku: string | null;
}

/** Its name and SKU: the linked stock item's SKU, else the variant's, else the item's. */
function askedProduct(
  cat: TransferCatalogItem & { sku?: string | null },
  variantId: string | null,
  stockSku: string | null | undefined,
): AskedProduct {
  const variant = variantId
    ? (cat.variants ?? []).find((v) => v.id === variantId)
    : undefined;
  return {
    name: variant ? `${cat.name} · ${variantLabel(cat, variant)}` : cat.name,
    sku: stockSku || variant?.sku || cat.sku || null,
  };
}

/** The asked lines' SKUs, trimmed and distinct. */
function askedSkus(
  indexes: readonly number[],
  asked: ReadonlyMap<number, AskedProduct>,
): string[] {
  const skus = indexes.map((i) => asked.get(i)?.sku?.trim() ?? '');
  return [...new Set(skus.filter(Boolean))];
}

/** The first stock item per SKU (case-insensitive); '' never matches. */
function firstBySku(
  items: ReadonlyArray<{ id: string; sku: string }>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const i of items) {
    const key = i.sku.trim().toLowerCase();
    if (key && !out.has(key)) out.set(key, i.id);
  }
  return out;
}

/** An audit field for a list, only when it has entries (ids only). */
function linesAudit<T extends { lineId: string }>(
  key: string,
  rows: readonly T[],
): Record<string, unknown> {
  if (!rows.length) return {};
  return {
    [key]:
      key === 'createAtDestination' ? rows.map((r) => r.lineId) : [...rows],
  };
}

/** `{ [key]: true }` only when set (a fingerprint that predates the flag stays). */
function flagWhenSet(
  key: string,
  on: boolean | undefined,
): Record<string, true> {
  return on ? { [key]: true } : {};
}

/** CQ-24: 422 `TRANSFER_PARTNER_BLOCKED`, naming the outlet and the reason. */
function partnerBlocked(
  outlet: string,
  reason: TransferPartnerBlock,
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'TRANSFER_PARTNER_BLOCKED',
    message:
      reason === 'feature_off'
        ? `${outlet} has stock transfers switched off, so it couldn’t open this transfer. Turn them on in its Settings › Features.`
        : `${outlet} isn’t on a plan that moves stock (Growth for your own outlets, Enterprise for a franchisee), so it can’t move stock. Choose a plan in its Settings › Billing.`,
    details: { outlet, reason },
  });
}
