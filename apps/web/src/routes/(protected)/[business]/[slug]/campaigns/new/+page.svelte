<script lang="ts">
  import { PageEmpty, PageHeader } from '@ocopus/ui';
  import { page } from '$app/state';
  import { campaignsPage } from '$lib/campaigns/access';
  import CampaignsGate from '$lib/campaigns/CampaignsGate.svelte';
  import Composer from '$lib/campaigns/Composer.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * New campaign (customers-brief §5.7): Audience → Message → Review & send.
   * UI-4e: the wizard keeps its pattern under the shared `PageHeader` (back
   * to Campaigns); closed or read-only states are `PageEmpty`.
   */
  let { data }: PageProps = $props();
  const p = $derived(campaignsPage(data));
  const access = $derived(data.campaigns);
  const client = browserStaffClient();
  const segmentId = $derived(page.url.searchParams.get('segment'));
</script>

<svelte:head
  ><title
    >{p
      ? m.campaigns_head_sub_business({ page: m.campaigns_new(), business: p.businessName })
      : m.campaigns_head_sub({ page: m.campaigns_new() })}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8 pb-28 sm:pb-8">
    <PageHeader
      title={m.campaigns_new()}
      description={m.campaigns_new_lead()}
      back={{ href: `${p.tenant}/campaigns`, label: m.campaigns_title() }}
    />
    {#if !access.read}
      <CampaignsGate page={p} {access} />
    {:else if !access.create}
      <PageEmpty
        kind="locked"
        level={2}
        icon="campaigns"
        title={m.campaigns_new_wait_title()}
        description={m.campaigns_new_wait_body()}
      />
    {:else}
      <Composer page={p} {access} {client} {segmentId} />
    {/if}
  </div>
{/if}
