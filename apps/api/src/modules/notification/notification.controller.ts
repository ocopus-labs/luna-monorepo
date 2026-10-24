import {
  Controller,
  Post,
  Get,
  Delete,
  Body,
  Param,
  Query,
  UsePipes,
  ValidationPipe,
  UseInterceptors,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { NotificationService } from './notification.service';
import { RegisterDeviceTokenDto, RemoveDeviceTokenDto } from './dto';
import { BusinessRoles, Sanitize, UserSession } from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/notifications')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class NotificationController {
  constructor(private readonly notificationService: NotificationService) {}

  @Post('device-token')
  @BusinessRoles(
    USER_ROLES.STAFF,
    USER_ROLES.MANAGER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.SUPER_ADMIN,
  )
  async registerDeviceToken(
    @Param('businessId') businessId: string,
    @Body() dto: RegisterDeviceTokenDto,
    @Session() session: UserSession,
  ) {
    const deviceToken = await this.notificationService.registerDevice(
      session.user.id,
      businessId,
      dto.token,
      dto.platform,
    );
    return { message: 'Device token registered', deviceToken };
  }

  @Delete('device-token')
  @BusinessRoles(
    USER_ROLES.STAFF,
    USER_ROLES.MANAGER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.SUPER_ADMIN,
  )
  async removeDeviceToken(
    @Body() dto: RemoveDeviceTokenDto,
    @Session() session: UserSession,
  ) {
    await this.notificationService.removeDevice(session.user.id, dto.token);
    return { message: 'Device token removed' };
  }

  @Get('history')
  @BusinessRoles(
    USER_ROLES.MANAGER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.SUPER_ADMIN,
  )
  async getHistory(
    @Param('businessId') businessId: string,
    @Query('type') type?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.notificationService.getHistory(businessId, {
      type,
      status,
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
    });
  }
}
