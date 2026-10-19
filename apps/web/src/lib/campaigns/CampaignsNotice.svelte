<script lang="ts">
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { m } from '@ocopus/i18n/messages';
  import type { CampaignsAccess, CampaignsPage } from './access';

  /**
   * Why the campaign pages are closed: the plan doesn't include campaigns
   * (Pro), the opt-in `campaigns` feature is off (owners get the way to turn
   * it on), or the role isn't MANAGER+.
   */
  interface Props {
    page: CampaignsPage;
    access: CampaignsAccess;
  }
  let { page: p, access }: Props = $props();
  const off = $derived(access.reason === 'feature_disabled');
</script>

{#if access.reason === 'plan'}
  <PlanLockedNotice
    feature="campaigns"
    tenant={p.tenant}
    owner={access.canEnableFeature}
    body={m.campaigns_notice_plan()}
  />
{:else}
  <StateNotice
    icon={off ? 'lock' : 'forbidden'}
    title={off ? m.campaigns_notice_off_title() : m.campaigns_notice_role_title()}
    body={off
      ? access.canEnableFeature
        ? m.campaigns_notice_off_owner()
        : m.campaigns_notice_off_ask()
      : m.campaigns_notice_role_body({ business: p.businessName })}
    href={off && access.canEnableFeature ? `${p.tenant}/settings/features` : null}
    action={m.campaigns_open_features()}
  />
{/if}
