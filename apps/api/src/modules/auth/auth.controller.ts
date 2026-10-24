import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  NotFoundException,
  UsePipes,
  ValidationPipe,
  ParseUUIDPipe,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import {
  ApiAcceptedResponse,
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { AuthService } from './auth.service';
import { AnonymizationService } from './anonymization.service';
import { DataExportService } from './data-export.service';
import { ConsentService } from './consent.service';
import { RecordConsentDto } from './dto/consent.dto';
import { DownloadDataExportDto } from './dto/data-export.dto';
import { UpdatePreferencesDto } from './dto/update-preferences.dto';
import {
  AccountOwnsBusinessesErrorDto,
  AssistantConsentListResponseDto,
  AssistantConsentWithdrawResponseDto,
  NoticeStatusResponseDto,
  DataExportResponseDto,
  DataExportStatusResponseDto,
  DeletionStatusResponseDto,
  UserPreferencesResponseDto,
  UserProfileResponseDto,
} from './dto/user-response.dto';
import { NotBusinessScoped, UserSession } from 'src/lib/common';

@Controller('users')
@UsePipes(new ValidationPipe({ transform: true }))
export class AuthController {
  constructor(
    private authService: AuthService,
    private anonymizationService: AnonymizationService,
    private dataExportService: DataExportService,
    private consentService: ConsentService,
  ) {}

  /**
   * The signed-in user's profile, including a pending deletion (BE-12).
   * `GET /users/profile` is the older path for the same response.
   */
  @Get(['me', 'profile'])
  @ApiOkResponse({ type: UserProfileResponseDto })
  async getProfile(
    @Session() session: UserSession,
  ): Promise<UserProfileResponseDto> {
    const user = await this.authService.getUserById(session.user.id);
    if (!user) throw new NotFoundException('User not found');
    return { user };
  }

  /**
   * Request account deletion (30-day grace period). Refused with 409
   * `ACCOUNT_OWNS_BUSINESSES` while the user owns a business or founded an
   * active franchise; `details` lists them.
   */
  @Delete('me')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiAcceptedResponse({ type: DeletionStatusResponseDto })
  @ApiConflictResponse({ type: AccountOwnsBusinessesErrorDto })
  async requestDeletion(
    @Session() session: UserSession,
  ): Promise<DeletionStatusResponseDto> {
    return this.anonymizationService.requestDeletion(session.user.id);
  }

  /**
   * Cancel a pending deletion request
   */
  @Post('me/cancel-deletion')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: DeletionStatusResponseDto })
  async cancelDeletion(
    @Session() session: UserSession,
  ): Promise<DeletionStatusResponseDto> {
    return this.anonymizationService.cancelDeletion(session.user.id);
  }

  /**
   * Ask for a copy of all account data (GDPR Art. 15/20, DPDP s.11;
   * compliance PR-4). 202: the ZIP is built in the background and a link
   * that works for 24 hours is emailed. Asking again while one is being
   * prepared returns that one.
   */
  @Post('me/export')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ medium: { ttl: 3_600_000, limit: 5 } })
  @ApiAcceptedResponse({ type: DataExportResponseDto })
  async exportData(
    @Session() session: UserSession,
    @Req() req: any,
  ): Promise<DataExportResponseDto> {
    const { job, reused } = await this.dataExportService.requestExport(
      session.user.id,
      { ipAddress: req.ip, userAgent: req.headers?.['user-agent'] },
    );
    return {
      message: reused
        ? 'An export is already being prepared'
        : 'Export started; we will email you a link',
      job,
      reused,
    };
  }

  /** The newest data export and its status. */
  @Get('me/export')
  @ApiOkResponse({ type: DataExportStatusResponseDto })
  async exportStatus(
    @Session() session: UserSession,
  ): Promise<DataExportStatusResponseDto> {
    return { job: await this.dataExportService.latest(session.user.id) };
  }

  /**
   * Download the ZIP: only for the signed-in owner of the export, with the
   * token from the emailed link, before it expires (404 / 410 / 409
   * `DATA_EXPORT_*`). Audited. A POST with the token in the body: a token
   * in the query string would end up in proxy and CDN logs.
   */
  @Post('me/export/:id/download')
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { ttl: 60_000, limit: 10 } })
  @ApiOkResponse({
    description: 'application/zip',
    content: {
      'application/zip': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async downloadExport(
    @Session() session: UserSession,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DownloadDataExportDto,
    @Req() req: any,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.dataExportService.download(
      session.user.id,
      id,
      dto.token,
      { ipAddress: req.ip, userAgent: req.headers?.['user-agent'] },
    );
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${file.filename}"`,
      'Cache-Control': 'no-store',
      'Content-Length': String(file.data.length),
    });
    res.end(file.data);
  }

  /**
   * Record consent choices (GDPR Art. 7 / ePrivacy). Captures the policy
   * version and request context; validated against the known consent types.
   */
  @Post('consent')
  async recordConsent(
    @Session() session: UserSession,
    @Body() body: RecordConsentDto,
    @Req() req: any,
  ) {
    const records = await this.consentService.record({
      userId: session?.user?.id || null,
      consents: body.consents,
      version: body.version,
      context: { ipAddress: req.ip, userAgent: req.headers?.['user-agent'] },
    });
    return { message: 'Consent recorded', records };
  }

  /**
   * Withdraw consent for a type (GDPR Art. 7(3) — as easy to withdraw as give).
   */
  @Post('consent/:type/revoke')
  @HttpCode(HttpStatus.OK)
  async revokeConsent(
    @Session() session: UserSession,
    @Param('type') type: string,
    @Req() req: any,
  ) {
    const record = await this.consentService.revoke(session.user.id, type, {
      ipAddress: req.ip,
      userAgent: req.headers?.['user-agent'],
    });
    return { message: 'Consent withdrawn', record };
  }

  /**
   * Get current user's full consent history
   */
  @Get('me/consents')
  async getConsents(@Session() session: UserSession) {
    const consents = await this.consentService.getHistory(session.user.id);
    return { consents };
  }

  /**
   * Get the current effective consent state per type (latest, non-revoked).
   */
  @Get('me/consents/effective')
  async getEffectiveConsents(@Session() session: UserSession) {
    const effective = await this.consentService.getEffective(session.user.id);
    return { effective };
  }

  /**
   * Where the user stands with the privacy notice (compliance PR-5): the
   * version in force, the one they acknowledged, whether `/consent` must ask
   * again, and the optional consents.
   */
  @Get('me/consents/notice')
  @ApiOkResponse({ type: NoticeStatusResponseDto })
  async getNoticeStatus(
    @Session() session: UserSession,
  ): Promise<NoticeStatusResponseDto> {
    return this.consentService.noticeStatus(session.user.id);
  }

  /** Businesses where the user agreed to the assistant's data disclosure. */
  @Get('me/consents/assistant')
  @ApiOkResponse({ type: AssistantConsentListResponseDto })
  async getAssistantConsents(
    @Session() session: UserSession,
  ): Promise<AssistantConsentListResponseDto> {
    return {
      consents: await this.consentService.assistantConsents(session.user.id),
    };
  }

  /**
   * Withdraw the assistant consent for one business (asked again next time).
   * `@NotBusinessScoped`: the membership guard must not engage, so someone
   * who has left the business (or whose business is suspended) can still
   * withdraw. The delete is scoped to the caller's own rows.
   */
  @Delete('me/consents/assistant/:businessId')
  @NotBusinessScoped()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AssistantConsentWithdrawResponseDto })
  async withdrawAssistantConsentForBusiness(
    @Session() session: UserSession,
    @Param('businessId') businessId: string,
    @Req() req: any,
  ): Promise<AssistantConsentWithdrawResponseDto> {
    return this.consentService.withdrawAssistantConsent(
      session.user.id,
      businessId,
      { ipAddress: req.ip, userAgent: req.headers?.['user-agent'] },
    );
  }

  /**
   * Deprecated alias of `DELETE me/consents/assistant/{businessId}` (FND-2),
   * documented until FND-3. Express matches both templates the same way and
   * the route above is registered first, so at run time every call (old
   * clients included) lands there; this handler stays for the contract
   * (and keeps its operation id, so generated names don't move).
   */
  @Delete('me/consents/assistant/:restaurantId')
  @NotBusinessScoped()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    deprecated: true,
    summary:
      'Deprecated alias of DELETE /users/me/consents/assistant/{businessId} (until FND-3).',
  })
  @ApiOkResponse({ type: AssistantConsentWithdrawResponseDto })
  async withdrawAssistantConsent(
    @Session() session: UserSession,
    @Param('restaurantId') businessId: string,
    @Req() req: any,
  ): Promise<AssistantConsentWithdrawResponseDto> {
    return this.withdrawAssistantConsentForBusiness(session, businessId, req);
  }

  /**
   * The user's notification and display preferences, defaults filled in.
   */
  @Get('me/preferences')
  @ApiOkResponse({ type: UserPreferencesResponseDto })
  async getPreferences(
    @Session() session: UserSession,
  ): Promise<UserPreferencesResponseDto> {
    const preferences = await this.authService.getUserPreferences(
      session.user.id,
    );
    return { preferences };
  }

  /**
   * Update preferences; only the fields sent change. Returns all of them.
   */
  @Patch('me/preferences')
  @ApiOkResponse({ type: UserPreferencesResponseDto })
  async updatePreferences(
    @Session() session: UserSession,
    @Body() body: UpdatePreferencesDto,
  ): Promise<UserPreferencesResponseDto> {
    const preferences = await this.authService.updateUserPreferences(
      session.user.id,
      body,
    );
    return { preferences };
  }

  // Removed (H1): `GET /users/users`, `GET /users/users/:userId`,
  // `POST /users/users/:userId/{role,permissions/grant,permissions/revoke,ban,unban}`
  // and `GET /users/permissions/check`. They had no tenant check. Platform
  // bans are `POST /admin/users/:id/ban|unban`; membership changes are the
  // `business/:businessId/team` routes.

  // `POST /users/verify-email` was removed too (R2-L3): it force-verified any
  // user for a platform FRANCHISE_OWNER, unaudited. The SUPER_ADMIN-only,
  // audited `POST /admin/users/:id/verify-email` is the one the frontend uses.
}
