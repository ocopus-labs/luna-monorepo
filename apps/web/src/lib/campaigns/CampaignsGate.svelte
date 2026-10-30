<script lang="ts">
  import { getFeatureBySlug } from '@ocopus/domain/browser';
  import { PageEmpty } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { tierLabel } from '$lib/settings/feature-labels';
  import type { CampaignsAccess, CampaignsPage } from './access';

  /**
   * Why the campaign pages are closed (UI-4e, on the shared `PageEmpty`;
   * replaces `CampaignsNotice`): the plan doesn't include campaigns, the
   * opt-in feature is off (owners get the way to turn it on, with a sketch of
   * the list to come), or the role isn't MANAGER+.
   */
  interface Props {
    page: CampaignsPage;
    access: CampaignsAccess;
  }
  let { page: p, access }: Props = $props();

  const def = $derived(getFeatureBySlug('campaigns'));
  const tier = $derived(def ? tierLabel(def.minimumTier) : null);
  const owner = $derived(access.canEnableFeature);
</script>

{#if access.reason === 'plan'}
  <PageEmpty
    kind="locked"
    level={2}
    icon="campaigns"
    title={tier
      ? m.billing_locked_on_tier({ feature: m.campaigns_title(), tier })
      : m.billing_locked_not_on_plan({ feature: m.campaigns_title() })}
    description={[
      m.campaigns_notice_plan(),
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
    icon="campaigns"
    title={m.campaigns_notice_off_title()}
    description={owner ? m.mkt_u4_campaigns_off_owner() : m.mkt_u4_campaigns_off_ask()}
    action={owner
      ? { label: m.mkt_u4_campaigns_turn_on(), href: `${p.tenant}/settings/features` }
      : null}
  >
    {#snippet preview()}
      <div
        class="flex max-w-xl flex-col divide-y divide-dashed rounded-2xl border border-dashed"
        aria-hidden="true"
      >
        {#each ['w-40', 'w-32', 'w-48'] as w (w)}
          <div class="flex items-center gap-4 px-4 py-3">
            <span class="flex flex-1 flex-col gap-1.5">
              <span class="h-3 {w} rounded hatch text-border"></span>
              <span class="h-2.5 w-24 rounded hatch text-border"></span>
            </span>
            <span class="h-3 w-12 rounded hatch text-border"></span>
          </div>
        {/each}
      </div>
    {/snippet}
  </PageEmpty>
{:else}
  <PageEmpty
    kind="restricted"
    level={2}
    title={m.campaigns_notice_role_title()}
    description={m.campaigns_notice_role_body({ business: p.businessName })}
  />
{/if}
