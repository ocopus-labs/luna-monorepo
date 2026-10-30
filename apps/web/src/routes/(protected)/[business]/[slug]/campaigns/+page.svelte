<script lang="ts">
  import {
    campaignKeys,
    fetchCampaigns,
    formatDate,
    toSectionState,
    type CampaignView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    PageTabs,
    TableSkeleton,
    countColumn,
    createDataTable,
    textColumn,
  } from '@ocopus/ui';
  import { campaignsPage, campaignsTabs } from '$lib/campaigns/access';
  import CampaignsGate from '$lib/campaigns/CampaignsGate.svelte';
  import { campaignStatus, statusDetail } from '$lib/campaigns/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Campaigns (customers-brief §5.7): newest first. The status is a word
   * ("Scheduled", "Sending") with its detail under it ("12 Nov, 18:00",
   * "140 / 412"); Sent and Failed are counts from recipient rows. Opens are
   * not tracked at launch, so there is no Opened column.
   *
   * UI-4e (List archetype): `PageHeader` with the area's tabs and one New
   * campaign (not repeated by the first run), the shared `DataTable` (a row
   * opens the campaign; Failed only coloured when it isn't zero), and
   * `CampaignsGate` when the area is closed.
   */
  let { data }: PageProps = $props();
  const p = $derived(campaignsPage(data));
  const access = $derived(data.campaigns);
  const client = browserStaffClient();

  const list = createQuery(() => ({
    queryKey: campaignKeys.list(p?.businessId ?? ''),
    queryFn: () => fetchCampaigns(client, p!.businessId),
    enabled: !!p && !!access?.read,
    refetchOnWindowFocus: true,
    // Keep a sending campaign's progress moving on the list too.
    refetchInterval: (q: { state: { data?: { campaigns: CampaignView[] } } }) =>
      q.state.data?.campaigns.some((c) => c.status === 'sending') ? 10_000 : false,
  }));
  const section = $derived(toSectionState(list, { isEmpty: (d) => d.campaigns.length === 0 }));
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );
  const tabsList = $derived(p && access ? campaignsTabs(p, access, 'campaigns') : []);
  const none = $derived(section.status === 'empty');

  const audience = (c: CampaignView) =>
    c.segmentDeleted
      ? m.campaigns_seg_deleted()
      : c.segment
        ? c.segment.name
        : m.campaigns_all_customers();
  const when = (c: CampaignView) => {
    const at = c.sentAt ?? c.sendStartedAt ?? c.scheduledAt ?? c.createdAt;
    return formatDate(at, { timeZone: p!.timezone });
  };

  const model = createDataTable<CampaignView>({
    get data() {
      return list.data?.campaigns ?? [];
    },
    getRowId: (c) => c.id,
    columns: [
      textColumn<CampaignView>({
        id: 'name',
        header: m.common_name(),
        value: (c) => c.name,
        sub: (c) => c.subject || null,
        primary: true,
        def: { enableSorting: false, size: 280 },
      }),
      textColumn<CampaignView>({
        id: 'audience',
        header: m.campaigns_audience(),
        value: audience,
        def: { enableSorting: false, meta: { hideOnMobile: true } },
      }),
      textColumn<CampaignView>({
        id: 'status',
        header: m.campaigns_seg_rule_status(),
        value: (c) => campaignStatus(c.status).label,
        sub: (c) => statusDetail(c, p!.timezone),
        def: { enableSorting: false },
      }),
      countColumn<CampaignView>({
        id: 'sent',
        header: m.campaigns_status_sent(),
        count: (c) => (c.sendStartedAt ? c.figures.sent : null),
        def: { enableSorting: false },
      }),
      countColumn<CampaignView>({
        id: 'failed',
        header: m.campaigns_status_failed(),
        count: (c) => (c.sendStartedAt ? c.figures.failed : null),
        tone: (c) => (c.figures.failed > 0 ? 'destructive' : 'default'),
        def: { enableSorting: false, meta: { hideOnMobile: true } },
      }),
      textColumn<CampaignView>({
        id: 'date',
        header: m.campaigns_date(),
        value: when,
        def: { enableSorting: false, meta: { hideOnMobile: true } },
      }),
    ],
  });
</script>

<svelte:head
  ><title
    >{p
      ? m.campaigns_head({ page: m.campaigns_title(), business: p.businessName })
      : m.campaigns_title()}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <PageHeader title={m.campaigns_title()} description={m.campaigns_list_lead()}>
      {#snippet actions()}
        {#if access.read && access.create && !none}
          <Button href={`${p.tenant}/campaigns/new`}
            ><Icon name="plus" size={16} />{m.campaigns_new()}</Button
          >
        {/if}
      {/snippet}
      {#snippet tabs()}
        {#if tabsList.length}<PageTabs label={m.campaigns_title()} tabs={tabsList} />{/if}
      {/snippet}
    </PageHeader>

    {#if !access.read}
      <CampaignsGate page={p} {access} />
    {:else}
      {#if access.graceReadOnly}
        <Alert tone="warning" title={m.campaigns_read_only_title()}>
          {m.campaigns_read_only_body()}
        </Alert>
      {/if}
      <SectionView
        state={section}
        noun={m.campaigns_noun_campaigns()}
        featureLabel={m.campaigns_title()}
        {featureHref}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
      >
        {#snippet loading()}
          <TableSkeleton
            label={m.campaigns_list_caption()}
            headers={[
              m.common_name(),
              m.campaigns_audience(),
              m.campaigns_seg_rule_status(),
              m.campaigns_status_sent(),
              m.campaigns_status_failed(),
              m.campaigns_date(),
            ]}
            rows={4}
            subLine
          />
        {/snippet}
        {#snippet empty()}
          <PageEmpty
            kind="first-run"
            level={2}
            icon="campaigns"
            title={m.campaigns_empty_title()}
            description={m.campaigns_empty_body()}
            action={access.create
              ? { label: m.campaigns_new(), href: `${p.tenant}/campaigns/new`, icon: 'plus' }
              : null}
          />
        {/snippet}
        {#snippet data()}
          <DataTable
            {model}
            label={m.campaigns_list_caption()}
            rowHref={(c) => `${p.tenant}/campaigns/${c.id}`}
          />
        {/snippet}
      </SectionView>
    {/if}
  </div>
{/if}
