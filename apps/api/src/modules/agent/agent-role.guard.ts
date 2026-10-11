import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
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
    const role = req.businessUser?.role;
    // Nothing to narrow: the global guards decide these requests alone.
    if (!businessId || !role) return true;
    await this.settings.assertRoleAllowed(businessId, role);
    return true;
  }
}
