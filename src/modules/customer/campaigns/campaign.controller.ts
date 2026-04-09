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
import { Session } from '@thallesp/nestjs-better-auth';
import { CampaignService } from './campaign.service';
import { CreateCampaignDto } from './dto';
import { BusinessRoles, Sanitize, UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/campaigns')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class CampaignController {
  constructor(private readonly campaignService: CampaignService) {}

  @Post()
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateCampaignDto,
    @Session() session: UserSession,
  ) {
    return this.campaignService.createCampaign(
      businessId,
      dto,
      session.user.id,
    );
  }

  @Get()
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async findAll(@Param('businessId') businessId: string) {
    return this.campaignService.getCampaigns(businessId);
  }

  @Get(':id')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async findOne(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    return this.campaignService.getCampaign(businessId, id);
  }

  @Post(':id/send')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async send(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    return this.campaignService.sendCampaign(businessId, id);
  }

  @Get(':id/stats')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async stats(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    return this.campaignService.getCampaignStats(businessId, id);
  }

  @Delete(':id')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async remove(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    return this.campaignService.deleteCampaign(businessId, id);
  }
}
