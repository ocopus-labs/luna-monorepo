import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiAcceptedResponse,
  ApiCreatedResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  CurrentBusinessUser,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { CampaignService } from './campaign.service';
import {
  CampaignAudienceDto,
  CampaignAudienceResponseDto,
  CampaignDeletedResponseDto,
  CampaignDetailResponseDto,
  CampaignListResponseDto,
  CampaignSendResponseDto,
  CampaignSettingsResponseDto,
  CampaignTestSendResponseDto,
  CreateCampaignDto,
  RenderCampaignDto,
  RenderedCampaignResponseDto,
  SendCampaignDto,
  UpdateCampaignSettingsDto,
} from './dto';

const viewer = (session: UserSession, bu: RequestBusinessUser) => ({
  userId: session.user.id,
  role: bu?.role ?? '',
});

/**
 * Campaigns (customers-brief §5.7; BE-CUS-07, -08, -26, -42): MANAGER+ and
 * opt-in through the `campaigns` feature. Static paths come before `:id`,
 * and `:id` is a UUID.
 */
@Controller('business/:businessId/campaigns')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@RequireBusinessFeature('campaigns')
@BusinessRoles(
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
)
export class CampaignController {
  constructor(private readonly campaignService: CampaignService) {}

  @Get()
  @ApiOkResponse({ type: CampaignListResponseDto })
  findAll(@Param('businessId') businessId: string) {
    return this.campaignService.getCampaigns(businessId);
  }

  @Post()
  @Sanitize()
  @ApiCreatedResponse({ type: CampaignDetailResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateCampaignDto,
    @Session() session: UserSession,
  ) {
    const { campaign } = await this.campaignService.createCampaign(
      businessId,
      dto,
      session.user.id,
    );
    return {
      campaign,
      timezone: (await this.campaignService.getSettings(businessId)).timezone,
    };
  }

  /** Who would get it, and who wouldn't and why (§5.7 step 1). */
  @Post('audience')
  @HttpCode(200)
  @ApiOkResponse({ type: CampaignAudienceResponseDto })
  audience(
    @Param('businessId') businessId: string,
    @Body() dto: CampaignAudienceDto,
  ) {
    return this.campaignService.audience(businessId, dto.segmentId ?? null);
  }

  /** The email exactly as sent, with the fixed footer (§5.7 step 2). */
  @Post('render')
  @HttpCode(200)
  @ApiOkResponse({ type: RenderedCampaignResponseDto })
  render(
    @Param('businessId') businessId: string,
    @Body() dto: RenderCampaignDto,
  ) {
    return this.campaignService.render(businessId, dto.subject, dto.body);
  }

  @Get('settings')
  @ApiOkResponse({ type: CampaignSettingsResponseDto })
  settings(@Param('businessId') businessId: string) {
    return this.campaignService.getSettings(businessId);
  }

  @Put('settings')
  @Sanitize()
  @ApiOkResponse({ type: CampaignSettingsResponseDto })
  updateSettings(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateCampaignSettingsDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    return this.campaignService.updateSettings(
      businessId,
      dto,
      viewer(session, bu),
    );
  }

  @Get(':id')
  @ApiOkResponse({ type: CampaignDetailResponseDto })
  findOne(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.campaignService.getCampaign(businessId, id);
  }

  /** Legacy alias of the detail. */
  @Get(':id/stats')
  @ApiOkResponse({ type: CampaignDetailResponseDto })
  stats(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.campaignService.getCampaignStats(businessId, id);
  }

  @Post(':id/audience')
  @HttpCode(200)
  @ApiOkResponse({ type: CampaignAudienceResponseDto })
  campaignAudience(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.campaignService.audience(businessId, null, id);
  }

  /** Send now or schedule, once per attempt key (BE-CUS-07). */
  @Post(':id/send')
  @HttpCode(202)
  @ApiAcceptedResponse({ type: CampaignSendResponseDto })
  send(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendCampaignDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    return this.campaignService.sendCampaign(
      businessId,
      id,
      dto,
      viewer(session, bu),
    );
  }

  /** To the signed-in user's own email only. */
  @Post(':id/test')
  @HttpCode(200)
  @Throttle({ medium: { ttl: 600_000, limit: 5 } })
  @ApiOkResponse({ type: CampaignTestSendResponseDto })
  test(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    return this.campaignService.sendTest(businessId, id, {
      ...viewer(session, bu),
      email: session.user.email,
    });
  }

  @Post(':id/unschedule')
  @HttpCode(200)
  @ApiOkResponse({ type: CampaignDetailResponseDto })
  unschedule(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    return this.campaignService.unschedule(businessId, id, viewer(session, bu));
  }

  @Post(':id/resume')
  @HttpCode(200)
  @ApiOkResponse({ type: CampaignDetailResponseDto })
  resume(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    return this.campaignService.resume(businessId, id, viewer(session, bu));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOkResponse({ type: CampaignDetailResponseDto })
  cancel(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    return this.campaignService.cancel(businessId, id, viewer(session, bu));
  }

  @Delete(':id')
  @ApiOkResponse({ type: CampaignDeletedResponseDto })
  remove(
    @Param('businessId') businessId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Session() session: UserSession,
  ) {
    return this.campaignService.deleteCampaign(businessId, id, session.user.id);
  }
}
