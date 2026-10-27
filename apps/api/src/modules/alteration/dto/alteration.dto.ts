import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ALTERATION_BOARD_COLUMNS,
  ALTERATION_CHARGE_MODES,
  ALTERATION_DUE_FILTERS,
  ALTERATION_LIMITS,
  ALTERATION_STATUSES,
  ALTERATION_WORK_KINDS,
  type AlterationChargeMode,
  type AlterationDueFilter,
  type AlterationStatus,
  type AlterationWorkKind,
} from '@ocopus/domain';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCALES = ['en', 'hi', 'mr'] as const;
const MOVE_TARGETS = ['received', 'in_progress', 'ready'] as const;

// ── Requests ───────────────────────────────────────────────────────────

/** One measurement as typed ("Inseam" / "31 in"). Sealed at rest. */
export class AlterationMeasurementDto {
  @IsString()
  @MaxLength(ALTERATION_LIMITS.measurementLabelMax)
  label: string;

  @IsString()
  @MaxLength(ALTERATION_LIMITS.measurementValueMax)
  value: string;
}

/**
 * RX-49: what charges for the alteration. Never an amount: a catalog service
 * item (SAC 9987/9988), priced and taxed by the server.
 *
 * - `line`: a service line already on the garment's bill (`orderItemId`).
 * - `separate`: a new unpaid bill for `menuItemId` (paid now or at
 *   collection, through the normal payment flow).
 */
export class AlterationChargeInputDto {
  @IsIn(ALTERATION_CHARGE_MODES)
  mode: AlterationChargeMode;

  /** `line`: the service line's id on the garment's order. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderItemId?: string;

  /** `separate`: the catalog service item. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  menuItemId?: string;
}

/** RX-49: take a garment in for alteration (a ticket on its sale line). */
export class CreateAlterationDto {
  /**
   * Client-minted key (a UUID), resent unchanged on every retry: a retry
   * returns the ticket (and the one charge bill) the first request made.
   */
  @IsString()
  @Length(8, 100)
  @Matches(/^[A-Za-z0-9_.:-]+$/)
  idempotencyKey: string;

  @IsUUID()
  orderId: string;

  /** The garment's line id on that order. */
  @IsString()
  @MaxLength(64)
  orderItemId: string;

  @IsArray()
  @ArrayMaxSize(ALTERATION_LIMITS.maxWork)
  @IsIn(ALTERATION_WORK_KINDS, { each: true })
  work: AlterationWorkKind[];

  /** Required with `other`. No personal data. */
  @IsOptional()
  @IsString()
  @MaxLength(ALTERATION_LIMITS.descriptionMax)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ALTERATION_LIMITS.maxMeasurements)
  @ValidateNested({ each: true })
  @Type(() => AlterationMeasurementDto)
  measurements?: AlterationMeasurementDto[];

  @IsOptional()
  @IsString()
  @MaxLength(ALTERATION_LIMITS.notesMax)
  notes?: string;

  /** A team member doing the work (or `tailorName`, not both). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tailorUserId?: string;

  /** An outside tailor's name. */
  @IsOptional()
  @IsString()
  @MaxLength(ALTERATION_LIMITS.tailorNameMax)
  tailorName?: string;

  /** Business calendar, today up to 180 days ahead. */
  @Matches(DATE)
  dueDate: string;

  /**
   * The customer the garment belongs to (else the order's customer). Needed
   * for the ready notice.
   */
  @IsOptional()
  @IsUUID()
  customerId?: string;

  /** The customer agreed to be told when it is ready. */
  @IsOptional()
  @IsBoolean()
  notifyCustomer?: boolean;

  /** The language of that notice. */
  @IsOptional()
  @IsIn(LOCALES)
  locale?: (typeof LOCALES)[number];

  @IsOptional()
  @ValidateNested()
  @Type(() => AlterationChargeInputDto)
  charge?: AlterationChargeInputDto;
}

/** RX-49: change a ticket's details (not its status or charge). */
export class UpdateAlterationDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ALTERATION_LIMITS.maxWork)
  @IsIn(ALTERATION_WORK_KINDS, { each: true })
  work?: AlterationWorkKind[];

  @IsOptional()
  @IsString()
  @MaxLength(ALTERATION_LIMITS.descriptionMax)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ALTERATION_LIMITS.maxMeasurements)
  @ValidateNested({ each: true })
  @Type(() => AlterationMeasurementDto)
  measurements?: AlterationMeasurementDto[];

  @IsOptional()
  @IsString()
  @MaxLength(ALTERATION_LIMITS.notesMax)
  notes?: string;

  /** Send both empty to unassign; one of them to assign. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tailorUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(ALTERATION_LIMITS.tailorNameMax)
  tailorName?: string;

  @IsOptional()
  @Matches(DATE)
  dueDate?: string;

  @IsOptional()
  @IsBoolean()
  notifyCustomer?: boolean;

  @IsOptional()
  @IsIn(LOCALES)
  locale?: (typeof LOCALES)[number];
}

/** RX-49: move a ticket on the board (collect and cancel have their own calls). */
export class MoveAlterationDto {
  @IsIn(MOVE_TARGETS)
  to: (typeof MOVE_TARGETS)[number];
}

/** RX-49: cancel a ticket (MANAGER+). */
export class CancelAlterationDto {
  @IsString()
  @Length(1, 300)
  reason: string;
}

export class AlterationListQueryDto {
  /** One board column; default: the open ones plus recent collections. */
  @IsOptional()
  @IsIn(ALTERATION_STATUSES)
  status?: AlterationStatus;

  @IsOptional()
  @IsIn(ALTERATION_DUE_FILTERS)
  due?: AlterationDueFilter;

  /** A team member's id, or `external` for outside tailors, or `none`. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tailor?: string;

  @IsOptional()
  @IsUUID()
  orderId?: string;

  @IsOptional()
  @IsUUID()
  customerId?: string;

  /** How many days of collected tickets the board shows (default 7). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(90)
  collectedDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ALTERATION_LIMITS.pageMax)
  limit?: number;
}

// ── Responses ──────────────────────────────────────────────────────────

export class AlterationCustomerDto {
  id: string;
  name: string;
  /** The phone's last four digits (never the number). */
  phoneLast4: string | null;
}

export class AlterationTailorDto {
  /** A team member's id; null for an outside tailor. */
  userId: string | null;
  name: string;
  external: boolean;
}

export class AlterationChargeDto {
  @IsIn(ALTERATION_CHARGE_MODES)
  mode: AlterationChargeMode;
  orderId: string;
  orderNumber: string;
  orderItemId: string;
  itemName: string;
  /** The service line's amount as billed (before the bill's GST if priced ex-tax). */
  lineAmount: number;
  /** What is still unpaid on the charge's bill. */
  balanceDue: number;
  paid: boolean;
  /**
   * `paid`, `due`, or `void` (the charge line was cancelled or returned, or
   * its bill cancelled or refunded): a void charge blocks collection unless a
   * manager waives it.
   */
  state: string;
  currency: string;
}

export class AlterationTicketDto {
  id: string;
  ticketNumber: number;
  /** `ALT-0042`. */
  number: string;
  @IsIn(ALTERATION_STATUSES)
  status: AlterationStatus;
  orderId: string;
  orderNumber: string;
  invoiceNumber: string | null;
  orderItemId: string;
  itemName: string;
  customer: AlterationCustomerDto | null;
  work: string[];
  description: string | null;
  /** Detail reads only (empty in lists). */
  measurements: AlterationMeasurementDto[];
  /** Detail reads only (null in lists). */
  notes: string | null;
  tailor: AlterationTailorDto | null;
  /** YYYY-MM-DD (business calendar). */
  dueDate: string;
  /** Open tickets only: `overdue`, `today` or `later`. */
  dueBucket: string | null;
  charge: AlterationChargeDto | null;
  notifyCustomer: boolean;
  locale: string | null;
  readyAt: Date | null;
  notifiedAt: Date | null;
  /** How the ready notice went (`sent`, `off`, `no-contact`, `declined`, …). */
  notifyResult: string | null;
  collectedAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class AlterationColumnCountsDto {
  received: number;
  in_progress: number;
  ready: number;
  collected: number;
}

export class AlterationTailorOptionDto {
  userId: string;
  name: string;
}

export class AlterationListResponseDto {
  tickets: AlterationTicketDto[];
  counts: AlterationColumnCountsDto;
  /** Open tickets due today and overdue (the filter chips). */
  dueToday: number;
  overdue: number;
  /** The business's date (YYYY-MM-DD) the buckets use. */
  today: string;
  /** Active team members (for the tailor picker and filter). */
  tailors: AlterationTailorOptionDto[];
}

export class AlterationResponseDto {
  ticket: AlterationTicketDto;
}

/** RX-49: collect body. */
export class CollectAlterationDto {
  /**
   * MANAGER+: hand the garment back although its charge was cancelled or
   * refunded (audited as `alteration.charge_waived`).
   */
  @IsOptional()
  @IsBoolean()
  waiveCharge?: boolean;
}

/** RX-49: a cancelled ticket, and whether its separate charge bill is still open. */
export class AlterationCancelResponseDto {
  ticket: AlterationTicketDto;
  /** The separate charge bill couldn't be cancelled (paid, or refused): settle it from the bill. */
  chargeBillLeftOpen: boolean;
}

/** Board columns in order, re-exported for the controller's docs. */
export const BOARD_COLUMNS = ALTERATION_BOARD_COLUMNS;
