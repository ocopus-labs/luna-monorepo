import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import {
  CENTRAL_PO_ALLOCATION_STATES,
  CENTRAL_PO_MAX_BRANCHES,
  MAX_PURCHASE_ORDER_LINES,
} from '@ocopus/domain';

/** One line × branch of a central PO's allocation (base units). */
export class PoAllocationEntryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  purchaseOrderItemId: string;

  /** The branch (a transfer partner of the warehouse). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  businessId: string;

  /** In the line's base unit (pc, g, ml); 3 dp; 0 removes the branch. */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  qty: number;
}

/**
 * `PUT …/purchase-orders/:id/allocations` (RX-51): the whole allocation;
 * rows left out are removed. A warehouse's PO only.
 */
export class SetPoAllocationsDto {
  @IsArray()
  @ArrayMaxSize(MAX_PURCHASE_ORDER_LINES * CENTRAL_PO_MAX_BRANCHES)
  @ValidateNested({ each: true })
  @Type(() => PoAllocationEntryDto)
  entries: PoAllocationEntryDto[];

  /** A retry with the same key does the same thing again (no double cancel). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  idempotencyKey: string;
}

/** `POST …/purchase-orders/:id/allocation-transfers`. */
export class CreateAllocationTransfersDto {
  /** A retry with the same key returns the same transfers. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  idempotencyKey: string;
}

// ── Responses ──────────────────────────────────────────────────────────

/** A branch the warehouse can allocate to (a transfer partner). */
export class PoAllocationBranchDto {
  businessId: string;
  name: string;
  @ApiProperty({ enum: ['store', 'warehouse'] })
  kind: string;
  /** RX-11: a delivery challan (same GSTIN) or a tax invoice at WAC (another GSTIN). */
  @ApiProperty({ enum: ['challan', 'invoice'] })
  document: string;
  /** Its place in the order's list (a short split's ties go first). */
  order: number;
  /** Still a partner the warehouse can transfer to. */
  available: boolean;
}

/** One branch's figures on one line (decimal strings, base unit). */
export class PoAllocationCellDto {
  businessId: string;
  /** What the branch should get from this line. */
  allocated: string;
  /** Taken off the allocation when the line closed short. */
  short: string;
  /** On live transfers from this order (requested before dispatch, sent after). */
  onTransfer: string;
  /** Left the warehouse. */
  dispatched: string;
  /** Still to send: allocated − on transfer. */
  want: string;
  /** What "Create transfers" would send now. */
  sendNow: string;
}

export class PoAllocationLineDto {
  purchaseOrderItemId: string;
  description: string;
  baseUnit: string;
  ordered: string;
  received: string;
  /** Received and not yet on a transfer. */
  available: string;
  /** Σ allocated. */
  allocated: string;
  closed: boolean;
  closedShort: boolean;
  @ApiProperty({ type: [PoAllocationCellDto] })
  cells: PoAllocationCellDto[];
}

/** A transfer created from the allocation. */
export class PoAllocationTransferDto {
  transferId: string;
  businessId: string;
  status: string;
  documentKind: string;
  /** Challan or invoice number once dispatched. */
  documentNumber: string | null;
  createdAt: string;
}

export class PoAllocationViewDto {
  purchaseOrderId: string;
  /** Only a warehouse allocates; false = nothing else here applies. */
  warehouse: boolean;
  /** Allocation can change (not cancelled, no run in progress). */
  editable: boolean;
  @ApiProperty({ enum: CENTRAL_PO_ALLOCATION_STATES })
  state: (typeof CENTRAL_PO_ALLOCATION_STATES)[number];
  /** Something would be sent by "Create transfers" now. */
  canCreateTransfers: boolean;
  @ApiProperty({ type: [PoAllocationBranchDto] })
  branches: PoAllocationBranchDto[];
  @ApiProperty({ type: [PoAllocationLineDto] })
  lines: PoAllocationLineDto[];
  @ApiProperty({ type: [PoAllocationTransferDto] })
  transfers: PoAllocationTransferDto[];
}

export class PoAllocationResponseDto {
  allocation: PoAllocationViewDto;
}

/** What "Create transfers" did for one branch. */
export class PoAllocationRunResultDto {
  businessId: string;
  name: string;
  @ApiProperty({ enum: ['created', 'replayed', 'failed'] })
  status: 'created' | 'replayed' | 'failed';
  transferId: string | null;
  /** Lines on the transfer. */
  lines: number;
  /** The refusal's code when it failed (e.g. `TRANSFER_NEEDS_GSTIN`). */
  code: string | null;
  message: string | null;
}

export class PoAllocationRunResponseDto {
  @ApiProperty({ type: [PoAllocationRunResultDto] })
  results: PoAllocationRunResultDto[];
  allocation: PoAllocationViewDto;
}
