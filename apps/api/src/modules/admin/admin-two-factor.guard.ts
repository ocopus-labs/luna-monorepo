import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { adminRequires2fa } from './admin-step-up.service';

const ALLOW_WITHOUT_2FA = 'admin:allow-without-2fa';

/** The few admin routes that answer before 2FA is on (the 2FA status). */
export const AllowWithout2fa = () => SetMetadata(ALLOW_WITHOUT_2FA, true);

/**
 * A super admin must have two-step verification on to use the admin console
 * (platform-admin brief §8, D15). Read fresh from the user row, never from a
 * cookie cache. `ADMIN_REQUIRE_2FA=false` opts out outside production only.
 */
@Injectable()
export class AdminTwoFactorGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!adminRequires2fa()) return true;
    if (
      this.reflector.getAllAndOverride<boolean>(ALLOW_WITHOUT_2FA, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return true;
    }
    const req = context
      .switchToHttp()
      .getRequest<{ session?: { user?: { id?: string } } }>();
    const userId = req.session?.user?.id;
    if (!userId) return true; // AuthGuard/@Roles already refused it.
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { twoFactorEnabled: true },
    });
    if (user?.twoFactorEnabled) return true;
    throw new ForbiddenException({
      code: 'ADMIN_TWO_FACTOR_REQUIRED',
      message:
        'Turn on two-step verification in your account security settings to use the admin console.',
    });
  }
}
