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
import { ConfigService } from '@nestjs/config';
import { Session } from '@thallesp/nestjs-better-auth';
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
import { primaryFrontendUrl } from 'src/lib/common/utils';

@Controller('business/:businessId/qr')
@UsePipes(new ValidationPipe({ transform: true }))
export class QrController {
  constructor(
    private readonly qrService: QrService,
    private readonly configService: ConfigService,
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
    const settings = await this.qrService.getUpiSettings(businessId);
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
    const settings = await this.qrService.updateUpiSettings(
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
    const result = await this.qrService.generatePaymentQr(
      businessId,
      dto.amount,
      dto.transactionNote,
    );
    return result;
  }

  /**
   * The table's QR code; created only when it has none. An existing code is
   * returned unchanged (`created: false`), so printed codes keep working
   * (BE-TBL-05, Q57).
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
    const baseUrl = primaryFrontendUrl();
    const result = await this.qrService.generateTableQr(
      businessId,
      tableId,
      baseUrl,
    );
    return result;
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
    const baseUrl = primaryFrontendUrl();
    const result = await this.qrService.generateAllTableQrs(
      businessId,
      baseUrl,
    );
    return result;
  }

  /**
   * New URL for one table (MANAGER+, audited `table.qr_rotated`). The old
   * printed code stops working: QR orders with its token get 403
   * `TABLE_QR_INVALID`.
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
    return this.qrService.rotateTableQr(
      businessId,
      tableId,
      primaryFrontendUrl(),
      session.user.id,
    );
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
