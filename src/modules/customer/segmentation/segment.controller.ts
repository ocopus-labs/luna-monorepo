import {
  Controller,
  Post,
  Get,
  Delete,
  Body,
  Param,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { SegmentService } from './segment.service';
import { CreateSegmentDto, PreviewSegmentDto } from './dto';
import { BusinessRoles, Sanitize } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/customers/segments')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class SegmentController {
  constructor(private readonly segmentService: SegmentService) {}

  @Post()
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateSegmentDto,
  ) {
    return this.segmentService.createSegment(businessId, dto);
  }

  @Get()
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async findAll(@Param('businessId') businessId: string) {
    return this.segmentService.getSegments(businessId);
  }

  @Post('preview')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async preview(
    @Param('businessId') businessId: string,
    @Body() dto: PreviewSegmentDto,
  ) {
    return this.segmentService.previewSegment(
      businessId,
      dto.rules as Record<string, any>,
    );
  }

  @Get(':segmentId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async findOne(
    @Param('businessId') businessId: string,
    @Param('segmentId') segmentId: string,
  ) {
    return this.segmentService.getSegment(businessId, segmentId);
  }

  @Post(':segmentId/refresh')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async refresh(
    @Param('businessId') businessId: string,
    @Param('segmentId') segmentId: string,
  ) {
    return this.segmentService.refreshSegment(businessId, segmentId);
  }

  @Delete(':segmentId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async remove(
    @Param('businessId') businessId: string,
    @Param('segmentId') segmentId: string,
  ) {
    return this.segmentService.deleteSegment(businessId, segmentId);
  }
}
