<script lang="ts">
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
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
    body="Email customers who agreed to hear from you."
  />
{:else}
<StateNotice
  icon={off ? 'lock' : 'forbidden'}
  title={off ? 'Campaigns are turned off' : 'Campaigns are run by managers'}
  body={off
    ? access.canEnableFeature
      ? 'Turn on Campaigns in Settings → Features to email customers who agreed to hear from you. Nothing is sent to anyone without their consent.'
      : 'An owner can turn on Campaigns in Settings → Features.'
    : `Your role in ${p.businessName} doesn’t send marketing email. Ask a manager.`}
  href={off && access.canEnableFeature ? `${p.tenant}/settings/features` : null}
  action="Open Features"
/>
{/if}
