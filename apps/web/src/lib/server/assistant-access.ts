import type { BusinessContext } from '@ocopus/client-core';
import { AGENT_MANAGE_ROLES, uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { AssistantAccess } from '$lib/assistant/access';

/**
 * The assistant's gate (PRD 15 AI-FR-01), read from the caller's evaluated
 * capability set (`assistant.status`: the API's own roles and feature/plan
 * guard for `GET /agent/status`). A refused role never reaches the browser's
 * agent client, so ACCOUNTANT makes no agent call at all.
 */
export function assistantAccess(context: BusinessContext, set: UiCapabilitySet): AssistantAccess {
  const result = uiCapabilities(set).result('assistant.status');
  return {
    allowed: result.allowed,
    reason: result.allowed ? null : result.reason,
    canManage: (AGENT_MANAGE_ROLES as readonly string[]).includes(context.role),
    role: context.role,
    enabledFeatures: [...context.business.enabledFeatures],
  };
}
