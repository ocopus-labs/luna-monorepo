import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { CashDrawerService } from './cash-drawer.service';
import {
  OpenDrawerDto,
  CloseDrawerDto,
  CurrentDrawerResponseDto,
  DrawerHistoryResponseDto,
  DrawerSessionResponseDto,
} from './dto';
import { FinancePageQueryDto } from 'src/modules/payment/dto/payment-finance.dto';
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
  @ApiCreatedResponse({ type: DrawerSessionResponseDto })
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

  /** Every member reads the open session and its ledger (finance-brief §3). */
  @Get('current')
  @ApiOkResponse({ type: CurrentDrawerResponseDto })
  async getCurrentSession(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    return this.cashDrawerService.getCurrentSession(businessId);
  }

  @Post('close')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: DrawerSessionResponseDto })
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
  @ApiOkResponse({ type: DrawerHistoryResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getHistory(
    @Param('businessId') businessId: string,
    @Query() query: FinancePageQueryDto,
  ) {
    const pagination = clampPagination(query.limit, query.offset);
    return this.cashDrawerService.getHistory(businessId, pagination);
  }

  @Get(':sessionId')
  @ApiOkResponse({ type: DrawerSessionResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getSessionById(
    @Param('businessId') businessId: string,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Session() session: UserSession,
  ) {
    return this.cashDrawerService.getSessionById(businessId, sessionId);
  }
}
