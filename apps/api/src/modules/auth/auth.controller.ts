import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  Req,
  HttpCode,
  HttpStatus,
  NotFoundException,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { AuthService } from './auth.service';
import { AnonymizationService } from './anonymization.service';
import { DataExportService } from './data-export.service';
import { ConsentService } from './consent.service';
import { RecordConsentDto } from './dto/consent.dto';
import { UpdatePreferencesDto } from './dto/update-preferences.dto';
import {
  AccountOwnsBusinessesErrorDto,
  AssistantConsentListResponseDto,
  AssistantConsentWithdrawResponseDto,
  NoticeStatusResponseDto,
  DataExportResponseDto,
  DeletionStatusResponseDto,
  UserPreferencesResponseDto,
  UserProfileResponseDto,
} from './dto/user-response.dto';
import { UserSession } from 'src/lib/common';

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
   * Export all user data (GDPR Article 20 — Data Portability)
   */
  @Post('me/export')
  @ApiCreatedResponse({ type: DataExportResponseDto })
  async exportData(
    @Session() session: UserSession,
  ): Promise<DataExportResponseDto> {
    const data = await this.dataExportService.generateExport(session.user.id);
    return {
      message: 'Data export generated',
      data: data as unknown as Record<string, unknown>,
    };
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
   * The parameter is `restaurantId`, not `businessId`, on purpose: the
   * membership guard must not engage, so someone who has left the business
   * (or whose business is suspended) can still withdraw. The delete is
   * scoped to the caller's own rows.
   */
  @Delete('me/consents/assistant/:restaurantId')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AssistantConsentWithdrawResponseDto })
  async withdrawAssistantConsent(
    @Session() session: UserSession,
    @Param('restaurantId') restaurantId: string,
    @Req() req: any,
  ): Promise<AssistantConsentWithdrawResponseDto> {
    return this.consentService.withdrawAssistantConsent(
      session.user.id,
      restaurantId,
      { ipAddress: req.ip, userAgent: req.headers?.['user-agent'] },
    );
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
