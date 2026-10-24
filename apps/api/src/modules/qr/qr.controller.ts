import {
  Controller,
  Get,
  Put,
  Post,
  Body,
  Param,
  UsePipes,
  ValidationPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { UpiService } from 'src/modules/payment';
import { QrService } from './qr.service';
import { ApiOkResponse } from '@nestjs/swagger';
import {
  UpdateUpiSettingsDto,
  GeneratePaymentQrDto,
  UpiSettingsResponseDto,
} from './dto';
import {
  BusinessRoles,
  RequireBusinessFeature,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

@Controller('business/:businessId/qr')
@UsePipes(new ValidationPipe({ transform: true }))
export class QrController {
  constructor(
    private readonly qrService: QrService,
    // BND-3b: UPI settings and the payment QR live in commerce (payment).
    private readonly upiService: UpiService,
  ) {}

  @Get('settings')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: UpiSettingsResponseDto })
  async getSettings(@Param('businessId') businessId: string) {
    const settings = await this.upiService.getUpiSettings(businessId);
    return { settings };
  }

  @Put('settings')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: UpiSettingsResponseDto })
  async updateSettings(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateUpiSettingsDto,
    @Session() session: UserSession,
  ) {
    const settings = await this.upiService.updateUpiSettings(
      businessId,
      dto,
      session.user.id,
    );
    return { settings };
  }

  @Post('payment')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async generatePaymentQr(
    @Param('businessId') businessId: string,
    @Body() dto: GeneratePaymentQrDto,
  ) {
    const result = await this.upiService.generatePaymentQr(
      businessId,
      dto.amount,
      dto.transactionNote,
    );
    return result;
  }

  /**
   * The table's QR code; created only when it has none. An existing code is
   * returned unchanged (`created: false`), so printed codes keep working
   * (BE-TBL-05, Q57). The link is the short link `<GUEST_ORIGIN>/t/<code>`.
   */
  @Post('table/:tableId')
  @RequireBusinessFeature('qr-ordering')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async generateTableQr(
    @Param('businessId') businessId: string,
    @Param('tableId') tableId: string,
  ) {
    return this.qrService.generateTableQr(businessId, tableId);
  }

  /** Creates codes for tables without one; never changes an existing URL. */
  @Post('tables/all')
  @RequireBusinessFeature('qr-ordering')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async generateAllTableQrs(@Param('businessId') businessId: string) {
    return this.qrService.generateAllTableQrs(businessId);
  }

  /**
   * New QR token for one table (MANAGER+, audited `table.qr_rotated`). Links
   * carrying the old token stop working (QR orders with it get 403
   * `TABLE_QR_INVALID`); the printed short link stays and opens the table
   * with the new token (PR D1).
   */
  @Post('table/:tableId/rotate')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('qr-ordering')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async rotateTableQr(
    @Param('businessId') businessId: string,
    @Param('tableId') tableId: string,
    @Session() session: UserSession,
  ) {
    return this.qrService.rotateTableQr(businessId, tableId, session.user.id);
  }

  /**
   * Replace the table's printed code (MANAGER+, audited `table.qr_reissued`):
   * a new short link and a new token. The code on the table stops working at
   * once; print the new one (PR D1).
   */
  @Post('table/:tableId/reissue')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('qr-ordering')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async reissueTableQr(
    @Param('businessId') businessId: string,
    @Param('tableId') tableId: string,
    @Session() session: UserSession,
  ) {
    return this.qrService.reissueTableQr(businessId, tableId, session.user.id);
  }

  /**
   * The stored code (link + image). MANAGER+, like generate and rotate: the
   * link carries the table's QR token, which lets a phone order on the table.
   */
  @Get('table/:tableId')
  @RequireBusinessFeature('qr-ordering')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async getTableQr(
    @Param('businessId') businessId: string,
    @Param('tableId') tableId: string,
  ) {
    return this.qrService.getTableQr(businessId, tableId);
  }
}
