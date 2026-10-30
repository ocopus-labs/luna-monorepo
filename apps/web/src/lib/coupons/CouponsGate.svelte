<script lang="ts">
  import { getFeatureBySlug } from '@ocopus/domain/browser';
  import { PageEmpty } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { tierLabel } from '$lib/settings/feature-labels';
  import type { CouponsAccess, CouponsPage } from './access';

  /**
   * Why the coupons pages are closed (UI-4e, on the shared `PageEmpty`;
   * replaces `CouponsNotice`): not on the plan, the `coupons` feature is off (owners get the
   * way to turn it on) or the role isn't MANAGER+ (STAFF apply codes at the
   * till instead).
   */
  interface Props {
    page: CouponsPage;
    access: CouponsAccess;
  }
  let { page: p, access }: Props = $props();
  const owner = $derived(access.canEnableFeature);
  const def = $derived(getFeatureBySlug('coupons'));
  const tier = $derived(def ? tierLabel(def.minimumTier) : null);
</script>

{#if access.reason === 'plan'}
  <PageEmpty
    kind="locked"
    level={2}
    icon="coupons"
    title={tier
      ? m.billing_locked_on_tier({ feature: m.coupons_title(), tier })
      : m.billing_locked_not_on_plan({ feature: m.coupons_title() })}
    description={[
      m.mkt_u4_coupons_plan_body(),
      owner
        ? m.billing_locked_compare()
        : tier
          ? m.billing_locked_ask_tier({ tier })
          : m.billing_locked_ask_upgrade(),
    ].join(' ')}
    action={owner ? { label: m.billing_see_plans(), href: `${p.tenant}/settings/billing` } : null}
  />
{:else if access.reason === 'feature_disabled'}
  <PageEmpty
    kind="first-run"
    level={2}
    icon="coupons"
    title={m.coupons_notice_off_title()}
    description={owner ? m.mkt_u4_coupons_off_owner() : m.mkt_u4_coupons_off_ask()}
    action={owner
      ? { label: m.mkt_u4_coupons_turn_on(), href: `${p.tenant}/settings/features` }
      : null}
  />
{:else}
  <PageEmpty
    kind="restricted"
    level={2}
    title={m.coupons_notice_role_title()}
    description={m.coupons_notice_role_body({ business: p.businessName })}
  />
{/if}
