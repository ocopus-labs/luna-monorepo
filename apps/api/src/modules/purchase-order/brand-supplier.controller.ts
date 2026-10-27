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
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { clampPagination, Sanitize, UserSession } from 'src/lib/common';
import { BrandSupplierService } from './brand-supplier.service';
import {
  BrandSupplierListQueryDto,
  BrandSupplierListResponseDto,
  BrandSupplierOutletResultDto,
  BrandSupplierResponseDto,
  CreateBrandSupplierDto,
  LinkBrandSupplierDto,
  SupplierBankResponseDto,
  UpdateBrandSupplierDto,
} from './dto';

/**
 * RX-51: the brand supplier master (HQ › Suppliers). Franchise routes carry
 * no business id, so the business guards don't apply: the service checks HQ
 * access first (`hqScope`: any member reads; the franchise owner writes
 * behind the RX-36 Enterprise write gate), and outlets come only from the
 * caller's scope.
 */
@Controller('franchise/:franchiseId/suppliers')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class BrandSupplierController {
  constructor(private readonly service: BrandSupplierService) {}

  @Get()
  @ApiOperation({
    summary: 'Brand supplier master with each one’s linked outlets',
  })
  @ApiOkResponse({ type: BrandSupplierListResponseDto })
  async list(
    @Param('franchiseId') franchiseId: string,
    @Query() query: BrandSupplierListQueryDto,
    @Session() session: UserSession,
  ): Promise<BrandSupplierListResponseDto> {
    const p = clampPagination(query.limit, query.offset);
    return this.service.list(franchiseId, session.user.id, {
      q: query.q,
      status: query.status,
      limit: p.limit,
      offset: p.offset,
    });
  }

  @Post()
  @ApiCreatedResponse({ type: BrandSupplierResponseDto })
  async create(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: CreateBrandSupplierDto,
    @Session() session: UserSession,
  ): Promise<BrandSupplierResponseDto> {
    return {
      supplier: await this.service.create(franchiseId, dto, session.user.id),
      results: [],
    };
  }

  @Get(':id')
  @ApiOkResponse({ type: BrandSupplierResponseDto })
  async get(
    @Param('franchiseId') franchiseId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<BrandSupplierResponseDto> {
    return {
      supplier: await this.service.get(franchiseId, id, session.user.id),
      results: [],
    };
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Edit a brand supplier; copied to its linked outlets',
  })
  @ApiOkResponse({ type: BrandSupplierResponseDto })
  async update(
    @Param('franchiseId') franchiseId: string,
    @Param('id') id: string,
    @Body() dto: UpdateBrandSupplierDto,
    @Session() session: UserSession,
  ): Promise<BrandSupplierResponseDto> {
    return this.service.update(franchiseId, id, dto, session.user.id);
  }

  @Get(':id/bank')
  @ApiOkResponse({ type: SupplierBankResponseDto })
  async bank(
    @Param('franchiseId') franchiseId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<SupplierBankResponseDto> {
    return {
      bank: await this.service.bankDetails(franchiseId, id, session.user.id),
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Delete a brand supplier; linked outlet suppliers stay as the outlets’ own',
  })
  async remove(
    @Param('franchiseId') franchiseId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<void> {
    await this.service.remove(franchiseId, id, session.user.id);
  }

  @Post(':id/links')
  @ApiOperation({
    summary:
      'Link (or re-sync) the brand supplier into outlets: creates or adopts each outlet’s own supplier',
  })
  @ApiCreatedResponse({ type: BrandSupplierResponseDto })
  async link(
    @Param('franchiseId') franchiseId: string,
    @Param('id') id: string,
    @Body() dto: LinkBrandSupplierDto,
    @Session() session: UserSession,
  ): Promise<BrandSupplierResponseDto> {
    return this.service.link(franchiseId, id, dto.businessIds, session.user.id);
  }

  @Delete(':id/links/:outletId')
  @ApiOkResponse({ type: BrandSupplierOutletResultDto })
  async unlink(
    @Param('franchiseId') franchiseId: string,
    @Param('id') id: string,
    @Param('outletId') outletId: string,
    @Session() session: UserSession,
  ): Promise<BrandSupplierOutletResultDto> {
    return this.service.unlink(franchiseId, id, outletId, session.user.id);
  }
}
