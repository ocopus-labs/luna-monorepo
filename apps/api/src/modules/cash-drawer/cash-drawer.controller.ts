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
  DrawerStatusDto,
  NoSaleDto,
  NoSaleResponseDto,
} from './dto';
import { FinancePageQueryDto } from 'src/modules/payment/dto/payment-finance.dto';
import {
  BusinessRoles,
  CurrentBusinessUser,
  Sanitize,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  blindCurrentDrawer,
  blindSessionResponse,
  isBlindDrawerViewer,
} from './cash-drawer.view';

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
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    const opened = await this.cashDrawerService.openDrawer(
      businessId,
      session.user.id,
      dto,
    );
    return isBlindDrawerViewer(bu?.role)
      ? blindSessionResponse(opened)
      : opened;
  }

  /**
   * Every member reads the open session (finance-brief §3). The ledger, the
   * expected amount and the movements only reach the money roles; STAFF get
   * the blind view (`blind: true`).
   */
  @Get('current')
  @ApiOkResponse({ type: CurrentDrawerResponseDto })
  async getCurrentSession(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    const current = await this.cashDrawerService.getCurrentSession(businessId);
    return isBlindDrawerViewer(bu?.role)
      ? blindCurrentDrawer(current)
      : current;
  }

  /**
   * CQ-3: whether a drawer is open and whether cash needs one, for the till's
   * "Drawer not open" banner before Charge. Every member (no figures).
   */
  @Get('status')
  @ApiOkResponse({ type: DrawerStatusDto })
  getStatus(@Param('businessId') businessId: string): Promise<DrawerStatusDto> {
    return this.cashDrawerService.drawerStatus(businessId);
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
    @CurrentBusinessUser() bu: RequestBusinessUser,
  ) {
    const blind = isBlindDrawerViewer(bu?.role);
    const closed = await this.cashDrawerService.closeDrawer(
      businessId,
      session.user.id,
      dto,
      { blind, role: bu?.role },
    );
    return blind ? blindSessionResponse(closed) : closed;
  }

  /**
   * "Open drawer" without a sale (tauri-offline-brief §3.10): managers and
   * up. The till pulses the drawer through its own printer once this is
   * recorded; the audit row is the record (`cash_drawer.no_sale`).
   */
  @Post('no-sale')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: NoSaleResponseDto })
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async recordNoSale(
    @Param('businessId') businessId: string,
    @Body() dto: NoSaleDto,
    @Session() session: UserSession,
  ) {
    return this.cashDrawerService.recordNoSale(
      businessId,
      session.user.id,
      dto,
    );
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
