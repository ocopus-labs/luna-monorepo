import type { BusinessContext } from '@ocopus/client-core';
// Tests only: evaluates the manifest the way the API's capability endpoint
// does, so access helpers can be exercised without a server.
import { evaluateUiCapabilities, type UiCapabilitySet } from '@ocopus/domain';

/**
 * The set `GET /business/:id/capabilities` returns for this context: the
 * same `CapabilityContext` the API builds from its guard state (role, type, kind,
 * status, features, the tier's plan features, grace) and the same tier.
 */
export function capabilitySetFor(context: BusinessContext): UiCapabilitySet {
  const tier = context.tier ?? 'FREE';
  const { allowed, denied } = evaluateUiCapabilities(
    {
      role: context.role,
      businessType: context.business.type,
      businessKind: context.business.businessKind ?? 'store',
      businessStatus: context.business.status,
      enabledFeatures: context.business.enabledFeatures,
      planFeatures: context.subscription?.planFeatures ?? null,
      graceActive: context.graceActive,
    },
    { tier },
  );
  return {
    version: 'test',
    role: context.role,
    tier,
    grace: !!context.graceActive,
    allowed,
    denied,
  };
}
