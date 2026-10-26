import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { canSeeStockCost } from '@ocopus/domain';
import {
  ActorThrottle,
  BusinessRoles,
  clampPagination,
  RequireBusinessFeature,
  Sanitize,
  SkipIpThrottle,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { CountService } from './count.service';
import { VarianceService } from './variance.service';
import { RefundRestockService } from './refund-restock.service';
import type { InventoryActor } from './inventory.service';
import type { InventoryRequest } from './inventory-request';
import {
  CreateStockCountDto,
  PostStockCountDto,
  RestockableResponseDto,
  ScanStockCountDto,
  StockCountScanResponseDto,
  StockCountLinesSavedDto,
  StockCountListQueryDto,
  StockCountListResponseDto,
  StockCountResponseDto,
  UpdateCountLinesDto,
  VarianceQueryDto,
  VarianceReportDto,
  WastageQueryDto,
  WastageReportDto,
} from './dto';

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

/**
 * RX-12: a hand scanner reads a few labels a second, and every scanner in a
 * shop shares one IP, so scans skip the per-IP tiers and are counted per
 * user and business instead.
 */
const COUNT_SCAN_THROTTLE = {
  scope: 'count-scans',
  limits: {
    short: { ttl: 1_000, limit: 10 },
    medium: { ttl: 10_000, limit: 60 },
    long: { ttl: 60_000, limit: 300 },
  },
};

const actorOf = (
  session: UserSession,
  req: InventoryRequest,
): InventoryActor => ({
  userId: session.user.id,
  name: session.user.name || 'Unknown',
  role: req?.businessUser?.role,
  context: { ipAddress: req?.ip, userAgent: req?.headers?.['user-agent'] },
});

/**
 * Stock counts, the variance report and the wastage log (inventory-brief
 * §3, §5.4–5.6, BE-INV-13). Registered ahead of the item controller so the
 * static segments win over its `:id`.
 *
 * Roles (§3): start/cancel/post MANAGER+; enter and submit STAFF+ (blind by
 * default, D13); variance OWN/FO/MGR/ACCT; wastage log STAFF+ with ₹ for
 * cost roles only (D19). The services enforce the same rules for any caller.
 */
@Controller('business/:businessId/inventory')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('inventory')
export class CountController {
  constructor(
    private readonly counts: CountService,
    private readonly variance: VarianceService,
    private readonly restock: RefundRestockService,
  ) {}

  @Get('counts')
  @ApiOkResponse({ type: StockCountListResponseDto })
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT)
  list(
    @Param('businessId') businessId: string,
    @Query() query: StockCountListQueryDto,
    @Req() req: InventoryRequest,
  ) {
    const p = clampPagination(query.limit, query.offset);
    return this.counts.list(
      businessId,
      { status: query.status, limit: p.limit, offset: p.offset },
      req?.businessUser?.role,
    );
  }

  @Post('counts')
  @ApiOkResponse({ type: StockCountResponseDto })
  @BusinessRoles(...MANAGERS)
  start(
    @Param('businessId') businessId: string,
    @Body() dto: CreateStockCountDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    return this.counts.start(businessId, dto, actorOf(session, req));
  }

  @Get('counts/:countId')
  @ApiOkResponse({ type: StockCountResponseDto })
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT)
  async get(
    @Param('businessId') businessId: string,
    @Param('countId') countId: string,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    return {
      count: await this.counts.get(businessId, countId, actorOf(session, req)),
    };
  }

  @Patch('counts/:countId/lines')
  @ApiOkResponse({ type: StockCountLinesSavedDto })
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  saveLines(
    @Param('businessId') businessId: string,
    @Param('countId') countId: string,
    @Body() dto: UpdateCountLinesDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    return this.counts.saveLines(
      businessId,
      countId,
      dto,
      actorOf(session, req),
    );
  }

  /**
   * RX-12: count by scan (STAFF+). Several devices may scan one count at
   * once; each scan is idempotent per attempt key.
   */
  @Post('counts/:countId/scans')
  @HttpCode(HttpStatus.OK)
  @SkipIpThrottle()
  @ActorThrottle(COUNT_SCAN_THROTTLE)
  @ApiOkResponse({ type: StockCountScanResponseDto })
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  scan(
    @Param('businessId') businessId: string,
    @Param('countId') countId: string,
    @Body() dto: ScanStockCountDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    return this.counts.scan(businessId, countId, dto, actorOf(session, req));
  }

  @Post('counts/:countId/submit')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: StockCountResponseDto })
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  submit(
    @Param('businessId') businessId: string,
    @Param('countId') countId: string,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    return this.counts.submit(businessId, countId, actorOf(session, req));
  }

  @Post('counts/:countId/post')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: StockCountResponseDto })
  @BusinessRoles(...MANAGERS)
  post(
    @Param('businessId') businessId: string,
    @Param('countId') countId: string,
    @Body() dto: PostStockCountDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    return this.counts.post(businessId, countId, dto, actorOf(session, req));
  }

  @Post('counts/:countId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: StockCountResponseDto })
  @BusinessRoles(...MANAGERS)
  cancel(
    @Param('businessId') businessId: string,
    @Param('countId') countId: string,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    return this.counts.cancel(businessId, countId, actorOf(session, req));
  }

  @Get('variance')
  @ApiOkResponse({ type: VarianceReportDto })
  @BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
  report(
    @Param('businessId') businessId: string,
    @Query() query: VarianceQueryDto,
    @Req() req: InventoryRequest,
  ) {
    return this.variance.report(businessId, query, req?.businessUser?.role);
  }

  @Get('wastage')
  @ApiOkResponse({ type: WastageReportDto })
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT)
  wastage(
    @Param('businessId') businessId: string,
    @Query() query: WastageQueryDto,
    @Req() req: InventoryRequest,
  ) {
    const p = clampPagination(query.limit, query.offset);
    return this.variance.wastage(
      businessId,
      { from: query.from, to: query.to, limit: p.limit, offset: p.offset },
      canSeeStockCost(req?.businessUser?.role),
    );
  }

  /** The refund dialog's "Return to stock" rows (MANAGER+, like refunds). */
  @Get('orders/:orderId/restock')
  @ApiOkResponse({ type: RestockableResponseDto })
  @BusinessRoles(...MANAGERS)
  restockable(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
  ) {
    return this.restock.restockable(businessId, orderId);
  }
}
