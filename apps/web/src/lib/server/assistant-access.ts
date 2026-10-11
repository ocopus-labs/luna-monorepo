import type { BusinessContext } from '@ocopus/client-core';
import { AGENT_MANAGE_ROLES, businessRoute, can } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { AssistantAccess } from '$lib/assistant/access';

/**
 * The assistant's gate (PRD 15 AI-FR-01), from the generated capability map
 * on the server: the API's own roles and feature/plan guard for
 * `GET /agent/status`. A refused role never reaches the browser's agent
 * client, so ACCOUNTANT makes no agent call at all.
 */
export function assistantAccess(context: BusinessContext): AssistantAccess {
  const result = can(capabilityContext(context), { route: businessRoute('agent/status') });
  return {
    allowed: result.allowed,
    reason: result.allowed ? null : result.reason,
    canManage: (AGENT_MANAGE_ROLES as readonly string[]).includes(context.role),
    role: context.role,
    enabledFeatures: [...context.business.enabledFeatures],
  };
}
