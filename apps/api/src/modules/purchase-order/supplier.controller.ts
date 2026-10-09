import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  clampPagination,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { SupplierService } from './supplier.service';
import {
  CreateSupplierDto,
  SupplierListQueryDto,
  SupplierListResponseDto,
  SupplierResponseDto,
  UpdateSupplierDto,
} from './dto/supplier.dto';

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

interface SupplierRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}

const contextOf = (req: SupplierRequest) => ({
  ipAddress: req?.ip,
  userAgent: req?.headers?.['user-agent'] as string | undefined,
});

/**
 * Suppliers (PRD 09 §5.2, BE-21): reads for any member, writes MGR+, behind
 * the `inventory` feature like the rest of purchasing.
 */
@Controller('business/:businessId/suppliers')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('inventory')
export class SupplierController {
  constructor(private readonly suppliers: SupplierService) {}

  @Get()
  @ApiOkResponse({ type: SupplierListResponseDto })
  async list(
    @Param('businessId') businessId: string,
    @Query() query: SupplierListQueryDto,
  ): Promise<SupplierListResponseDto> {
    const page = clampPagination(query.limit, query.offset);
    return this.suppliers.list(businessId, {
      q: query.q,
      status: query.status,
      ...page,
    });
  }

  @Get(':id')
  @ApiOkResponse({ type: SupplierResponseDto })
  async get(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ): Promise<SupplierResponseDto> {
    return { supplier: await this.suppliers.get(businessId, id) };
  }

  @Post()
  @BusinessRoles(...MANAGERS)
  @ApiCreatedResponse({ type: SupplierResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateSupplierDto,
    @Session() session: UserSession,
    @Req() req: SupplierRequest,
  ): Promise<SupplierResponseDto> {
    return {
      supplier: await this.suppliers.create(businessId, dto, {
        userId: session.user.id,
        context: contextOf(req),
      }),
    };
  }

  @Patch(':id')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: SupplierResponseDto })
  async update(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateSupplierDto,
    @Session() session: UserSession,
    @Req() req: SupplierRequest,
  ): Promise<SupplierResponseDto> {
    return {
      supplier: await this.suppliers.update(businessId, id, dto, {
        userId: session.user.id,
        context: contextOf(req),
      }),
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @BusinessRoles(...MANAGERS)
  async remove(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: SupplierRequest,
  ): Promise<void> {
    await this.suppliers.remove(businessId, id, {
      userId: session.user.id,
      context: contextOf(req),
    });
  }
}
