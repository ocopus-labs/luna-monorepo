import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { CENTRAL_PO_ALLOCATION_STATES } from '@ocopus/domain';
import {
  FranchiseCoverageSummaryDto,
  FranchiseUncoveredOutletDto,
} from './franchise-response.dto';

/**
 * RX-43 (retail-erp-plan §6 M2): HQ oversight of the brand's stock
 * transfers and purchasing. Every read goes through `hqScope` (area managers
 * see only their outlets; outlets not on Enterprise are named in
 * `notCovered`, never with a figure). Money is per outlet in its own
 * currency, totals per currency; money fields are null (and `money` false)
 * for a role without revenue visibility, which gets the counts only.
 */

export const HQ_TRANSFER_STATES = [
  'open',
  'requested',
  'in_transit',
  'received',
  'discrepancy',
] as const;
export type HqTransferState = (typeof HQ_TRANSFER_STATES)[number];

/** RX-51: central POs one HQ purchasing read lists (newest first). */
export const HQ_CENTRAL_PO_LIMIT = 50;

/** Whole local days since dispatch, at the destination. */
export const HQ_TRANSIT_AGEING_BUCKETS = [
  'd0_2',
  'd3_7',
  'd8_14',
  'd15_plus',
] as const;
export type HqTransitAgeingBucket = (typeof HQ_TRANSIT_AGEING_BUCKETS)[number];

/** Received / discrepancy window: local days back from today (each outlet's clock). */
export const HQ_TRANSFER_DAYS_DEFAULT = 30;
export const HQ_TRANSFER_DAYS_MAX = 92;
export const HQ_TRANSFER_PAGE_DEFAULT = 50;
export const HQ_TRANSFER_PAGE_MAX = 100;

// ── Queries ──────────────────────────────────────────────────────────────

export class HqTransfersQueryDto {
  /** One outlet in the caller's scope; any other id reads nothing. */
  @IsOptional()
  @IsUUID()
  businessId?: string;

  /**
   * The list: `open` (default: requested, approved, in transit),
   * `requested` (requested or approved, not dispatched), `in_transit`,
   * `received` (closed in the window) or `discrepancy` (closed in the window
   * with short, excess or damaged pieces).
   */
  @IsOptional()
  @IsIn([...HQ_TRANSFER_STATES], {
    message:
      'state must be open, requested, in_transit, received or discrepancy',
  })
  state?: HqTransferState;

  /** Received / discrepancy window in local days (default 30, at most 92). */
  @ApiProperty({ required: false, minimum: 1, maximum: 92 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(HQ_TRANSFER_DAYS_MAX)
  days?: number;

  @ApiProperty({ required: false, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(HQ_TRANSFER_PAGE_MAX)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  offset?: number;
}

export class HqPurchasingQueryDto {
  /** One outlet in the caller's scope; any other id reads nothing. */
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

// ── Shared ───────────────────────────────────────────────────────────────

/**
 * Where the caller may open the outlet's own screens (it is a manager,
 * owner or accountant there, directly or through the brand): the tenant
 * path is `/<type>/<slug>`. Null when the caller has no such access.
 */
export class HqOutletLinkDto {
  type: string;
  slug: string;
}

export class HqOversightOutletDto {
  businessId: string;
  name: string;
  /** RX-08 `business_kind`: `store` | `warehouse`. */
  @ApiProperty({ enum: ['store', 'warehouse'] })
  kind: string;
  currency: string;
  @ApiProperty({ enum: ['covered', 'grace'] })
  coverage: 'covered' | 'grace';
  graceUntil: string | null;
  link: HqOutletLinkDto | null;
}

// ── Transfers ────────────────────────────────────────────────────────────

export class HqTransferPartyDto {
  businessId: string;
  name: string;
  @ApiProperty({ enum: ['store', 'warehouse'] })
  kind: string;
}

export class HqTransferRowDto {
  id: string;
  @ApiProperty({
    enum: [
      'requested',
      'approved',
      'in_transit',
      'partially_received',
      'received',
    ],
  })
  status: string;
  from: HqTransferPartyDto;
  to: HqTransferPartyDto;
  /** `challan` (one GSTIN) or `invoice` (RX-11, two GSTINs). */
  @ApiProperty({ enum: ['challan', 'invoice'] })
  documentKind: string;
  /** The challan or invoice number once dispatched. */
  documentNumber: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  closedAt: string | null;
  /** Whole local days since dispatch at the destination while on the road. */
  daysInTransit: number | null;
  @ApiProperty({ enum: [...HQ_TRANSIT_AGEING_BUCKETS], nullable: true })
  ageing: HqTransitAgeingBucket | null;
  lineCount: number;
  /** Closed with short, excess or damaged pieces. */
  discrepancy: boolean;
  /** The source's currency (the transfer is valued at its cost). */
  currency: string;
  /** At the source's dispatched cost; null without revenue visibility. */
  valueSent: string | null;
  /** Still on the road (sent − received − damaged, at cost). */
  valueInTransit: string | null;
  valueShort: string | null;
  valueExcess: string | null;
  valueDamaged: string | null;
  /**
   * The outlet whose transfer screen the caller may open for this row (the
   * destination first while it is on the road, else the source), or null.
   */
  openAt: HqOutletLinkDto | null;
}

/**
 * One outlet's side of the brand's transfers. Values are the sending
 * outlet's cost: a row adds only the transfers valued in the row's own
 * currency (`currencies` carries every one).
 */
export class HqTransferOutletDto extends HqOversightOutletDto {
  /** Asked for (as source or destination), not approved yet. */
  requested: number;
  /** Approved here as the source, not dispatched yet. */
  awaitingDispatch: number;
  /** Coming in: dispatched to it, not all received. */
  inTransitIn: number;
  inTransitInValue: string | null;
  /** Going out: dispatched by it, not all received. */
  inTransitOut: number;
  inTransitOutValue: string | null;
  /** The oldest inbound transfer still on the road, in local days. */
  oldestInTransitDays: number | null;
  /** Closed into it in the window. */
  received: number;
  receivedValue: string | null;
  /** Of those, closed with short, excess or damaged pieces. */
  discrepancies: number;
  shortValue: string | null;
  excessValue: string | null;
  damagedValue: string | null;
}

export class HqTransitAgeingDto {
  @ApiProperty({ enum: [...HQ_TRANSIT_AGEING_BUCKETS] })
  bucket: HqTransitAgeingBucket;
  count: number;
  /** Null without revenue visibility. */
  value: string | null;
}

export class HqTransferCurrencyDto {
  currency: string;
  inTransit: number;
  inTransitValue: string;
  ageing: HqTransitAgeingDto[];
  receivedValue: string;
  shortValue: string;
  excessValue: string;
  damagedValue: string;
}

export class HqTransferSummaryDto {
  /** Requested or approved, not dispatched. */
  requested: number;
  inTransit: number;
  /**
   * Closed in the window, each transfer once, by either side in scope (so it
   * can exceed the outlets' own `received`, which counts destinations only).
   */
  received: number;
  discrepancies: number;
  /** In-transit transfers per age bucket (counts; values per currency below). */
  ageing: HqTransitAgeingDto[];
}

export class HqTransfersDto {
  asOf: string;
  money: boolean;
  /** The received / discrepancy window in local days. */
  days: number;
  @ApiProperty({ enum: [...HQ_TRANSFER_STATES] })
  state: HqTransferState;
  summary: HqTransferSummaryDto;
  /** Per currency of the source outlet; empty without revenue visibility. */
  currencies: HqTransferCurrencyDto[];
  outlets: HqTransferOutletDto[];
  /** A page of the list for `state`. */
  transfers: HqTransferRowDto[];
  /** Rows in the list for `state` (all pages). */
  total: number;
  coverage: FranchiseCoverageSummaryDto;
  notCovered: FranchiseUncoveredOutletDto[];
}

export class HqTransfersResponseDto {
  transfers: HqTransfersDto;
}

// ── Purchasing ───────────────────────────────────────────────────────────

/** Payables by days past due (RX-07 buckets, outlet time zone). */
export class HqPayableAgeingDto {
  not_due: string;
  d0_30: string;
  d31_60: string;
  d61_90: string;
  d90_plus: string;
}

/**
 * UI-4a: open purchase orders split by where they stand, as counts. The
 * parts add up to `openPos`: waiting for approval, sent (nothing received
 * yet), partly received, and late (sent or partly received, past the
 * expected date on the outlet's calendar; late wins over the other two).
 */
export class HqPoStateCountsDto {
  awaiting: number;
  sent: number;
  partlyReceived: number;
  late: number;
}

/** UI-4a: the same parts as money still to receive (they add up to `openPoValue`). */
export class HqPoStateValuesDto {
  awaiting: string;
  sent: string;
  partlyReceived: string;
  late: string;
}

/**
 * UI-4a: goods receipts still to bill by how long ago they were received,
 * on the outlet's calendar: this week (0–6 days), 1–4 weeks (7–27 days),
 * older (28 days and more). Counts add up to `receiptsToBill`.
 */
export class HqReceiptAgeCountsDto {
  thisWeek: number;
  weeks1to4: number;
  older: number;
}

/** UI-4a: the same buckets as money (they add up to `receiptsToBillValue`). */
export class HqReceiptAgeValuesDto {
  thisWeek: string;
  weeks1to4: string;
  older: string;
}

export class HqPurchasingOutletDto extends HqOversightOutletDto {
  /** Purchase orders still being written (not sent). */
  draftPos: number;
  /** Waiting for an owner to approve (RX-03). */
  awaitingApproval: number;
  /** Sent or partly received (and waiting for approval): goods still due. */
  openPos: number;
  /** Open POs past their expected date (outlet's calendar). */
  overduePos: number;
  /** What open PO lines still have to receive (incl. tax); null without revenue visibility. */
  openPoValue: string | null;
  /** Goods receipts with goods or charges not on a bill yet. */
  receiptsToBill: number;
  /** Their unbilled goods (at the receipt cost) plus unbilled charges. */
  receiptsToBillValue: string | null;
  /** The oldest of those receipts (outlet's calendar date). */
  oldestReceiptToBill: string | null;
  /** UI-4a: `openPos` by state (counts: every role). */
  posByState: HqPoStateCountsDto;
  /** UI-4a: `receiptsToBill` by age (counts: every role). */
  receiptsByAge: HqReceiptAgeCountsDto;
  /** Suppliers the outlet owes money to. */
  suppliersOwed: number;
  /** Suppliers with something past due. */
  suppliersOverdue: number;
  /** = the outlet's own Payables total (opening + bills − notes − payments). */
  balance: string | null;
  /** What is owed, before credits. */
  open: string | null;
  /** Advances, unbilled debit notes, overpaid bills: `open − credit = balance`. */
  credit: string | null;
  /** Unallocated vendor payments (advances), voided ones excluded. */
  advances: string | null;
  /** UI-4a: of `advances`, the part paid more than 30 days ago (outlet's calendar). */
  advancesOver30Days: string | null;
  overdue: string | null;
  ageing: HqPayableAgeingDto | null;
}

export class HqPurchasingCurrencyDto {
  currency: string;
  outlets: number;
  openPoValue: string;
  receiptsToBillValue: string;
  balance: string;
  open: string;
  credit: string;
  advances: string;
  /** UI-4a: of `advances`, paid more than 30 days ago. */
  advancesOver30Days: string;
  overdue: string;
  ageing: HqPayableAgeingDto;
  /** UI-4a: `openPoValue` by PO state. */
  posByState: HqPoStateValuesDto;
  /** UI-4a: `receiptsToBillValue` by receipt age. */
  receiptsByAge: HqReceiptAgeValuesDto;
}

/** RX-51: one branch of a central PO (quantities in base units). */
export class HqCentralPoBranchDto {
  businessId: string;
  /** The branch's name (it may be outside the caller's own scope). */
  name: string;
  allocated: string;
  /** On live transfers from the order. */
  onTransfer: string;
  /** Left the warehouse. */
  dispatched: string;
  /** Received at the branch. */
  received: string;
  /** Taken off when a line closed short. */
  short: string;
}

/**
 * RX-51: a central PO at a warehouse in scope, with how its branch
 * allocation stands. Quantities only (base units summed over lines, which
 * share a unit in retail: pieces).
 */
export class HqCentralPoDto {
  /** The warehouse. */
  businessId: string;
  warehouseName: string;
  purchaseOrderId: string;
  orderNumber: string;
  status: string;
  orderDate: string;
  expectedDate: string | null;
  supplierName: string | null;
  ordered: string;
  received: string;
  allocated: string;
  onTransfer: string;
  dispatched: string;
  short: string;
  @ApiProperty({ enum: CENTRAL_PO_ALLOCATION_STATES })
  state: (typeof CENTRAL_PO_ALLOCATION_STATES)[number];
  @ApiProperty({ type: [HqCentralPoBranchDto] })
  branches: HqCentralPoBranchDto[];
  /** Where the caller opens the PO at the warehouse (null: no access there). */
  link: HqOutletLinkDto | null;
}

export class HqPurchasingDto {
  asOf: string;
  money: boolean;
  outlets: HqPurchasingOutletDto[];
  /**
   * RX-51: the newest central POs (warehouse POs split among branches) of
   * the warehouses in scope, not cancelled, up to `HQ_CENTRAL_PO_LIMIT`.
   */
  @ApiProperty({ type: [HqCentralPoDto] })
  centralPos: HqCentralPoDto[];
  /** Per currency over the outlets; empty without revenue visibility. */
  currencies: HqPurchasingCurrencyDto[];
  /**
   * Franchisee outlets that share only the HQ console (sales, menu,
   * activity): their buying and what they owe their suppliers stay theirs.
   * Named only, no figures.
   */
  consoleOnly: FranchiseUncoveredOutletDto[];
  coverage: FranchiseCoverageSummaryDto;
  notCovered: FranchiseUncoveredOutletDto[];
}

export class HqPurchasingResponseDto {
  purchasing: HqPurchasingDto;
}
