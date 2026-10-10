<script lang="ts">
  import { Button, Icon } from '@ocopus/ui';
  import { page } from '$app/state';
  import { campaignsPage } from '$lib/campaigns/access';
  import CampaignsNotice from '$lib/campaigns/CampaignsNotice.svelte';
  import Composer from '$lib/campaigns/Composer.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /** New campaign (customers-brief §5.7): Audience → Message → Review & send. */
  let { data }: PageProps = $props();
  const p = $derived(campaignsPage(data));
  const access = $derived(data.campaigns);
  const client = browserStaffClient();
  const segmentId = $derived(page.url.searchParams.get('segment'));
</script>

<svelte:head><title>New campaign · Campaigns{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8 pb-28 sm:pb-8">
    <header class="flex flex-col gap-3">
      <Button
        variant="ghost"
        size="sm"
        href={`${p.tenant}/campaigns`}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="arrow-left" size={16} />Campaigns</Button
      >
      <div class="flex flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          New campaign
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          See who gets it, write it, then send it now or at a set time.
        </p>
      </div>
    </header>
    {#if !access.read}
      <CampaignsNotice page={p} {access} />
    {:else if !access.create}
      <StateNotice
        icon="lock"
        title="New campaigns wait for the plan"
        body="Campaigns are read-only during the plan grace period."
      />
    {:else}
      <Composer page={p} {access} {client} {segmentId} />
    {/if}
  </div>
{/if}
