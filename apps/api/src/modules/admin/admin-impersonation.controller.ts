import {
  BadRequestException,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import type { Request, Response } from 'express';
import type { UserSession } from 'src/lib/common';
import {
  ADMIN_SESSION_COOKIE,
  AdminImpersonationService,
} from './admin-impersonation.service';
import { StopImpersonationResponseDto } from './dto/admin-console.dto';

/**
 * `POST /admin/impersonate/stop` (platform-admin brief §9, ADM-FR-03). Its own
 * controller because the caller is the **support session** (the target
 * user), not a super admin, so the console's class-level `@Roles` can't
 * apply. It is authenticated (never `@AllowAnonymous`, BE-PA-23): AuthGuard
 * needs the support session, `ImpersonationGuard` lets this path through
 * even after expiry, and the service re-checks the admin's own signed cookie,
 * role and session before restoring it.
 */
@Controller('admin/impersonate')
export class AdminImpersonationController {
  constructor(private readonly impersonation: AdminImpersonationService) {}

  @Post('stop')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: StopImpersonationResponseDto })
  async stop(
    @Session() session: UserSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StopImpersonationResponseDto> {
    if (!session.session?.impersonatedBy || !session.session.id) {
      throw new BadRequestException({
        code: 'NOT_IMPERSONATING',
        message: 'This is not a support session.',
      });
    }
    const cookie = await this.impersonation.cookieConfig();
    const ua = req.headers['user-agent'];
    const cookies = req.cookies as Record<string, string> | undefined;
    const { adminToken } = await this.impersonation.stop(
      session.session.id,
      cookies?.[ADMIN_SESSION_COOKIE],
      { ipAddress: req.ip, userAgent: Array.isArray(ua) ? ua[0] : ua },
    );
    res.clearCookie(ADMIN_SESSION_COOKIE, cookie.options);
    if (adminToken) {
      res.cookie(
        cookie.name,
        this.impersonation.signedAdminCookie(adminToken, cookie.secret),
        { ...cookie.options, maxAge: 7 * 24 * 60 * 60 * 1000 },
      );
    } else {
      res.clearCookie(cookie.name, cookie.options);
    }
    return { success: true, restored: !!adminToken };
  }
}
