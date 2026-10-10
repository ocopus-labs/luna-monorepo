import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { SegmentService } from './segment.service';
import { CreateSegmentDto, PreviewSegmentDto } from './dto';
import {
  SegmentDeletedResponseDto,
  SegmentDetailResponseDto,
  SegmentListResponseDto,
  SegmentMutationResponseDto,
  SegmentPreviewResponseDto,
} from '../campaigns/dto';

/**
 * Segments (customers-brief §5.6; BE-CUS-26, -40): MANAGER+, part of the
 * opt-in `campaigns` feature. Unknown rule fields are refused (400), not
 * ignored. `:segmentId` is a UUID so `preview` can never be read as one.
 */
@Controller('business/:businessId/customers/segments')
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
@RequireBusinessFeature('campaigns')
@BusinessRoles(
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
)
export class SegmentController {
  constructor(private readonly segmentService: SegmentService) {}

  @Post()
  @Sanitize()
  @ApiCreatedResponse({ type: SegmentMutationResponseDto })
  create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateSegmentDto,
  ) {
    return this.segmentService.createSegment(businessId, dto);
  }

  @Get()
  @ApiOkResponse({ type: SegmentListResponseDto })
  findAll(@Param('businessId') businessId: string) {
    return this.segmentService.getSegments(businessId);
  }

  /** Live count and up to 20 masked rows (BE-CUS-11). */
  @Post('preview')
  @HttpCode(200)
  @ApiOkResponse({ type: SegmentPreviewResponseDto })
  preview(
    @Param('businessId') businessId: string,
    @Body() dto: PreviewSegmentDto,
  ) {
    return this.segmentService.previewSegment(businessId, dto.rules);
  }

  @Get(':segmentId')
  @ApiOkResponse({ type: SegmentDetailResponseDto })
  findOne(
    @Param('businessId') businessId: string,
    @Param('segmentId', ParseUUIDPipe) segmentId: string,
  ) {
    return this.segmentService.getSegment(businessId, segmentId);
  }

  @Post(':segmentId/refresh')
  @HttpCode(200)
  @ApiOkResponse({ type: SegmentMutationResponseDto })
  refresh(
    @Param('businessId') businessId: string,
    @Param('segmentId', ParseUUIDPipe) segmentId: string,
  ) {
    return this.segmentService.refreshSegment(businessId, segmentId);
  }

  @Delete(':segmentId')
  @ApiOkResponse({ type: SegmentDeletedResponseDto })
  remove(
    @Param('businessId') businessId: string,
    @Param('segmentId', ParseUUIDPipe) segmentId: string,
  ) {
    return this.segmentService.deleteSegment(businessId, segmentId);
  }
}
