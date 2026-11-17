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
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { Sanitize, UserSession } from 'src/lib/common';
import { PromotionService } from './promotion.service';
import {
  CreateSchemeDto,
  SchemeListResponseDto,
  SchemeResponseDto,
  UpdateSchemeDto,
} from './dto';

/**
 * RX-21: brand schemes, set by franchise HQ for every outlet on the brand
 * catalog (an outlet applies them when it has Promotions on). Franchise
 * routes carry no business id, so the business guards don't apply: the
 * service checks HQ access first (`validateFranchiseAccess`: any member
 * reads, the franchise owner writes) and every write passes the RX-36
 * HQ coverage gate (`assertHqWritable`; pricing v4: Growth+ company, Enterprise network).
 */
@Controller('franchise/:franchiseId/promotions')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class BrandPromotionController {
  constructor(private readonly service: PromotionService) {}

  @Get()
  @ApiOkResponse({ type: SchemeListResponseDto })
  async list(
    @Param('franchiseId') franchiseId: string,
    @Session() session: UserSession,
  ) {
    const promotions = await this.service.listForFranchise(
      franchiseId,
      session.user.id,
    );
    return {
      promotions,
      // QA HQ-1: where these schemes don't apply (Promotions off).
      reach: await this.service.reachForFranchise(franchiseId, session.user.id),
    };
  }

  @Post()
  @ApiCreatedResponse({ type: SchemeResponseDto })
  async create(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: CreateSchemeDto,
    @Session() session: UserSession,
  ) {
    return {
      promotion: await this.service.createForFranchise(
        franchiseId,
        dto,
        session.user.id,
      ),
    };
  }

  @Patch(':id')
  @ApiOkResponse({ type: SchemeResponseDto })
  async update(
    @Param('franchiseId') franchiseId: string,
    @Param('id') id: string,
    @Body() dto: UpdateSchemeDto,
    @Session() session: UserSession,
  ) {
    return {
      promotion: await this.service.updateForFranchise(
        franchiseId,
        id,
        dto,
        session.user.id,
      ),
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async archive(
    @Param('franchiseId') franchiseId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
  ): Promise<void> {
    await this.service.archiveForFranchise(franchiseId, id, session.user.id);
  }
}
