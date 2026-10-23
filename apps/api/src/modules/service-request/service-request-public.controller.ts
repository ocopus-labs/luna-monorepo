import { ApiOkResponse } from '@nestjs/swagger';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { AllowAnonymous, GUEST_POLL_THROTTLE } from 'src/lib/common';
import { qrDeviceFromRequest } from 'src/lib/qr-abuse';
import { ServiceRequestService } from './service-request.service';
import {
  CancelServiceRequestDto,
  CancelServiceRequestResponseDto,
  CreateServiceRequestDto,
  CreateServiceRequestResponseDto,
  GuestServiceRequestsQueryDto,
  GuestServiceRequestsResponseDto,
} from './dto';

/**
 * Guest side of "call staff" (restroiq-gaps-brief §2, WC-01): no session.
 * The table QR (`table` + `t`) or a table-QR order's `trackingToken` says
 * which table; the device is the `qr_did` cookie or the `x-device-id` header.
 */
@Controller('public/order/:slug/service-requests')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class ServiceRequestPublicController {
  constructor(private readonly service: ServiceRequestService) {}

  /**
   * The table's live calls (type, status, age; no staff names, no other
   * tables), and the guest's bill when a bill call is live. `enabled: false`
   * when the business doesn't take calls. Polled every 5 s while one is open;
   * guests at one table share the restaurant's address, hence the roomy limit.
   */
  @Get()
  @AllowAnonymous()
  // QA-7: per guest device (10 / 2 s), per IP + store, per IP.
  @Throttle(GUEST_POLL_THROTTLE)
  @ApiOkResponse({ type: GuestServiceRequestsResponseDto })
  list(
    @Param('slug') slug: string,
    @Query() query: GuestServiceRequestsQueryDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.service.listForGuest(
      slug,
      query,
      qrDeviceFromRequest(req, res),
    );
  }

  /**
   * Call a waiter, the bill or water. A live call of the same type at the
   * table is returned as is (`deduplicated: true`). Refusals: 403
   * `TABLE_QR_INVALID` / `QR_ORDERING_BLOCKED`, 409 `TABLE_QR_PAUSED` /
   * `SERVICE_REQUESTS_OFF` / `TABLE_CALLS_MUTED` / `TABLE_NOT_SEATED`, 400
   * `TABLE_PIN_REQUIRED` / `TABLE_PIN_INVALID`, 429
   * `SERVICE_REQUEST_COOLDOWN` (with `retryAfter`) / `SERVICE_REQUEST_LIMIT`.
   */
  @Post()
  @HttpCode(HttpStatus.OK)
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 60000, limit: 10 },
  })
  @ApiOkResponse({ type: CreateServiceRequestResponseDto })
  create(
    @Param('slug') slug: string,
    @Body() dto: CreateServiceRequestDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.service.createFromGuest(
      slug,
      dto,
      qrDeviceFromRequest(req, res),
    );
  }

  /** Cancel this device's own call. Someone else's call is a 404. */
  @Post(':requestId/cancel')
  @HttpCode(HttpStatus.OK)
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 60000, limit: 20 },
  })
  @ApiOkResponse({ type: CancelServiceRequestResponseDto })
  cancel(
    @Param('slug') slug: string,
    @Param('requestId') requestId: string,
    @Body() dto: CancelServiceRequestDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.service.cancelFromGuest(
      slug,
      requestId,
      dto,
      qrDeviceFromRequest(req, res),
    );
  }
}
