import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { InventoryActor } from 'src/modules/inventory';
import { CentralPoService } from './central-po.service';
import {
  CreateAllocationTransfersDto,
  PoAllocationResponseDto,
  PoAllocationRunResponseDto,
  SetPoAllocationsDto,
} from './dto';

/** Who allocates and makes transfers: the transfer managers (RX-09). */
const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

/** Who reads it: the managers and the accountant (no money on it). */
const READERS = [...MANAGERS, USER_ROLES.ACCOUNTANT] as const;

interface PoRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: PoRequest): InventoryActor => ({
  userId: session.user.id,
  name: session.user.name || 'Unknown',
  role: req?.businessUser?.role ?? null,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

/**
 * RX-51 central buying: a warehouse PO's split among branches and the
 * transfers made from it. Needs Inventory (the PO) and Stock transfers
 * (Enterprise). Online only (back-office document).
 */
@Controller('business/:businessId/purchase-orders')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('inventory')
export class CentralPoController {
  constructor(private readonly central: CentralPoService) {}

  @Get(':id/allocations')
  @RequireBusinessFeature('stock-transfers')
  @BusinessRoles(...READERS)
  @ApiOperation({
    summary:
      'A warehouse PO’s branch allocation: per line and branch, allocated, on transfers, dispatched and what would be sent now',
  })
  @ApiOkResponse({ type: PoAllocationResponseDto })
  async view(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ): Promise<PoAllocationResponseDto> {
    return { allocation: await this.central.view(businessId, id) };
  }

  @Put(':id/allocations')
  @RequireBusinessFeature('stock-transfers')
  @BusinessRoles(...MANAGERS)
  @ApiOperation({
    summary:
      'Replace a warehouse PO’s branch allocation (until dispatch; pending transfers below it are cancelled)',
  })
  @ApiOkResponse({ type: PoAllocationResponseDto })
  async set(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: SetPoAllocationsDto,
    @Session() session: UserSession,
    @Req() req: PoRequest,
  ): Promise<PoAllocationResponseDto> {
    return {
      allocation: await this.central.setAllocations(
        businessId,
        id,
        dto,
        actorOf(session, req),
      ),
    };
  }

  @Post(':id/allocation-transfers')
  @RequireBusinessFeature('stock-transfers')
  @BusinessRoles(...MANAGERS)
  @ApiOperation({
    summary:
      'Create one transfer per branch from what is received and still allocated (short receipt split pro rata)',
  })
  @ApiCreatedResponse({ type: PoAllocationRunResponseDto })
  async createTransfers(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: CreateAllocationTransfersDto,
    @Session() session: UserSession,
    @Req() req: PoRequest,
  ): Promise<PoAllocationRunResponseDto> {
    return this.central.createTransfers(
      businessId,
      id,
      dto.idempotencyKey,
      actorOf(session, req),
    );
  }
}
