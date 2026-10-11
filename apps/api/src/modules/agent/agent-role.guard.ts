import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { RequestBusinessUser } from 'src/lib/common';
import { AgentSettingsService } from './agent-settings.service';

/**
 * The per-business role switch (BE-AI-06): an owner can turn the assistant
 * off for managers or staff. Runs after the global guards, which have
 * already admitted the role (`AGENT_ROLES`) and attached the membership, so
 * this only narrows. Refused with `ROLE_REQUIRED`, the roles guard's code.
 */
@Injectable()
export class AgentRoleGuard implements CanActivate {
  constructor(private readonly settings: AgentSettingsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      params?: Record<string, string>;
      businessUser?: RequestBusinessUser;
    }>();
    const businessId = req.params?.businessId;
    // Every route here is under `business/:businessId`; without the id there
    // is no business to narrow and the global guards have already decided.
    if (!businessId) return true;
    const role = req.businessUser?.role;
    // BusinessAccessGuard always attaches the membership before this runs.
    // If it ever does not (guard order regressed), refuse rather than let the
    // owner's switch go unenforced.
    if (!role) {
      throw new ForbiddenException({
        code: 'BUSINESS_ACCESS_DENIED',
        message: 'You do not have access to this business.',
      });
    }
    await this.settings.assertRoleAllowed(businessId, role);
    return true;
  }
}
