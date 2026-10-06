import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { CashDrawerService } from './cash-drawer.service';
import { OpenDrawerDto, CloseDrawerDto } from './dto';
import {
  BusinessRoles,
  Sanitize,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/cash-drawer')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class CashDrawerController {
  constructor(private readonly cashDrawerService: CashDrawerService) {}

  @Post('open')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async openDrawer(
    @Param('businessId') businessId: string,
    @Body() dto: OpenDrawerDto,
    @Session() session: UserSession,
  ) {
    return this.cashDrawerService.openDrawer(businessId, session.user.id, dto);
  }

  @Get('current')
  async getCurrentSession(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    return this.cashDrawerService.getCurrentSession(businessId);
  }

  @Post('close')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async closeDrawer(
    @Param('businessId') businessId: string,
    @Body() dto: CloseDrawerDto,
    @Session() session: UserSession,
  ) {
    return this.cashDrawerService.closeDrawer(businessId, session.user.id, dto);
  }

  @Get('history')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getHistory(
    @Param('businessId') businessId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const pagination = clampPagination(limit, offset);
    return this.cashDrawerService.getHistory(businessId, pagination);
  }

  @Get(':sessionId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getSessionById(
    @Param('businessId') businessId: string,
    @Param('sessionId') sessionId: string,
    @Session() session: UserSession,
  ) {
    return this.cashDrawerService.getSessionById(businessId, sessionId);
  }
}
