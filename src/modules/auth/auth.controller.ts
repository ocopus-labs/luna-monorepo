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
  Logger,
  InternalServerErrorException,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { AuthService, UserWithRole } from './auth.service';
import { AnonymizationService } from './anonymization.service';
import { DataExportService } from './data-export.service';
import { ConsentService } from './consent.service';
import { RecordConsentDto } from './dto/consent.dto';
import { UpdatePreferencesDto } from './dto/update-preferences.dto';
import { UserSession } from 'src/lib/common';

@Controller('users')
@UsePipes(new ValidationPipe({ transform: true }))
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private authService: AuthService,
    private anonymizationService: AnonymizationService,
    private dataExportService: DataExportService,
    private consentService: ConsentService,
  ) {}

  /**
   * Get current user profile
   */
  @Get('profile')
  async getProfile(@Session() session: UserSession) {
    try {
      const user = await this.authService.getUserById(session.user.id);
      return { user };
    } catch (error) {
      this.logger.error('Error getting profile:', error);
      throw new InternalServerErrorException('Failed to get profile');
    }
  }

  /**
   * Request account deletion (30-day grace period)
   */
  @Delete('me')
  @HttpCode(HttpStatus.ACCEPTED)
  async requestDeletion(@Session() session: UserSession) {
    return this.anonymizationService.requestDeletion(session.user.id);
  }

  /**
   * Cancel a pending deletion request
   */
  @Post('me/cancel-deletion')
  @HttpCode(HttpStatus.OK)
  async cancelDeletion(@Session() session: UserSession) {
    return this.anonymizationService.cancelDeletion(session.user.id);
  }

  /**
   * Export all user data (GDPR Article 20 — Data Portability)
   */
  @Post('me/export')
  async exportData(@Session() session: UserSession) {
    const data = await this.dataExportService.generateExport(session.user.id);
    return { message: 'Data export generated', data };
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
   * Get current user's notification preferences
   */
  @Get('me/preferences')
  async getPreferences(@Session() session: UserSession) {
    try {
      const preferences = await this.authService.getUserPreferences(
        session.user.id,
      );
      return { preferences };
    } catch (error) {
      this.logger.error('Error getting preferences:', error);
      throw new InternalServerErrorException('Failed to get preferences');
    }
  }

  /**
   * Update current user's notification preferences
   */
  @Patch('me/preferences')
  async updatePreferences(
    @Session() session: UserSession,
    @Body() body: UpdatePreferencesDto,
  ) {
    try {
      const preferences = await this.authService.updateUserPreferences(
        session.user.id,
        body as Record<string, boolean>,
      );
      return { preferences };
    } catch (error) {
      this.logger.error('Error updating preferences:', error);
      throw new InternalServerErrorException('Failed to update preferences');
    }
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
