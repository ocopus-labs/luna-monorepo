<script lang="ts">
  import {
    campaignKeys,
    cancelCampaign,
    deleteCampaign,
    fetchCampaign,
    formatCount,
    formatDateTime,
    invalidateCampaigns,
    renderCampaign,
    resumeCampaign,
    toPresentedError,
    toSectionState,
    unscheduleCampaign,
    type CampaignView,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    ErrorState,
    FactList,
    Icon,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    RowActions,
    Section,
    Skeleton,
    StatusTimeline,
    toast,
    type Fact,
    type StatusStep,
  } from '@ocopus/ui';
  import { BarList, FunnelChart, type BarListItem, type FunnelStep } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { campaignsPage } from '$lib/campaigns/access';
  import CampaignsGate from '$lib/campaigns/CampaignsGate.svelte';
  import EmailPreview from '$lib/campaigns/EmailPreview.svelte';
  import {
    TERMINAL,
    campaignStatus,
    exclusionRows,
    pauseReason,
    statusDetail,
  } from '$lib/campaigns/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * One campaign (customers-brief §5.7 detail): status history, figures from
   * recipient rows (sent, failed with reasons, excluded at send because
   * consent changed, still waiting), the audience as it was when sending
   * started, and the message. While sending it polls every 5 s, uncached,
   * and stops at a terminal state. Recipients are counts only (D15).
   *
   * UI-4e (Detail archetype): `PageHeader` (back, status badge, the status
   * detail and audience as its meta line, Stop / Resume as actions, Delete
   * in the overflow menu), a `KpiGrid` once sending started (sent leads;
   * came back, failed, excluded and waiting only when they aren't zero), a
   * `FunnelChart` from the audience through sent to customers who ordered
   * within 14 days of the email (a return rate, not attribution: opens aren't
   * tracked), then the history, the reasons, the audience and the message on
   * `Section`.
   */
  let { data }: PageProps = $props();
  const p = $derived(campaignsPage(data));
  const access = $derived(data.campaigns);
  const id = $derived(page.params.campaignId ?? '');
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const q = createQuery(() => ({
    queryKey: campaignKeys.detail(p?.businessId ?? '', id),
    queryFn: () => fetchCampaign(client, p!.businessId, id),
    enabled: !!p && !!access?.read && !!id,
    staleTime: 0,
    refetchInterval: (query: { state: { data?: { campaign: CampaignView } } }) =>
      query.state.data?.campaign.status === 'sending' ? 5_000 : false,
  }));
  const section = $derived(toSectionState(q));
  const tz = $derived(q.data?.timezone ?? p?.timezone ?? 'Asia/Kolkata');

  // The message as sent, rendered by the server with the fixed footer.
  const preview = createQuery(() => ({
    queryKey: [
      ...campaignKeys.detail(p?.businessId ?? '', id),
      'render',
      q.data?.campaign.updatedAt ?? '',
    ] as const,
    queryFn: () =>
      renderCampaign(client, p!.businessId, {
        subject: q.data!.campaign.subject ?? '',
        body: q.data!.campaign.body,
      }),
    enabled: !!p && !!q.data,
  }));

  const at = (v: string | null | undefined) => (v ? formatDateTime(v, { timeZone: tz }) : null);

  function steps(c: CampaignView): StatusStep[] {
    const out: StatusStep[] = [
      {
        id: 'created',
        label: m.campaigns_step_created(),
        detail: c.createdByName
          ? m.campaigns_created_by({ time: at(c.createdAt) ?? '', name: c.createdByName })
          : `${at(c.createdAt)}`,
        at: c.createdAt,
        tone: 'done',
      },
    ];
    if (c.scheduledAt) {
      out.push({
        id: 'scheduled',
        label: m.campaigns_scheduled_for({ time: at(c.scheduledAt) ?? '' }),
        at: c.scheduledAt,
        tone: 'done',
      });
    }
    if (c.sendStartedAt)
      out.push({
        id: 'sending',
        label: m.campaigns_step_sending_started(),
        detail: at(c.sendStartedAt),
        at: c.sendStartedAt,
        tone: 'done',
      });
    if (c.status === 'paused')
      out.push({
        id: 'paused',
        label: m.campaigns_status_paused(),
        detail: pauseReason(c, tz),
        tone: 'waiting',
      });
    if (c.status === 'scheduled')
      out.push({ id: 'wait', label: m.campaigns_step_waiting(), tone: 'waiting' });
    if (c.status === 'sending')
      out.push({
        id: 'progress',
        label: m.campaigns_sending_progress({ detail: statusDetail(c, tz) ?? '' }),
        tone: 'waiting',
      });
    if (c.status === 'sent')
      out.push({
        id: 'sent',
        label: m.campaigns_status_sent(),
        detail: at(c.sendFinishedAt),
        at: c.sendFinishedAt,
        tone: 'success',
      });
    if (c.status === 'partially_failed') {
      out.push({
        id: 'pf',
        label: m.campaigns_step_some_failed(),
        detail: at(c.sendFinishedAt),
        at: c.sendFinishedAt,
        tone: 'destructive',
      });
    }
    if (c.status === 'failed')
      out.push({
        id: 'failed',
        label: m.campaigns_status_failed(),
        detail: at(c.sendFinishedAt),
        at: c.sendFinishedAt,
        tone: 'destructive',
      });
    if (c.status === 'cancelled')
      out.push({
        id: 'cancelled',
        label: m.campaigns_status_cancelled(),
        detail: at(c.sendFinishedAt),
        tone: 'done',
      });
    return out;
  }

  /** Nothing counted yet: a draft, a scheduled send, or no recipients. */
  const beforeSend = (c: CampaignView) =>
    c.status === 'draft' ||
    c.status === 'scheduled' ||
    (c.figures.recipients === 0 && !c.sendStartedAt);
  const waitingOf = (c: CampaignView) =>
    c.figures.pending + c.figures.sending + c.figures.deferred;
  const audienceOf = (c: CampaignView) =>
    c.segmentDeleted
      ? m.campaigns_seg_deleted()
      : c.segment
        ? c.segment.name
        : m.campaigns_all_customers();

  /**
   * Audience → sent → came back, the stages the data really has (no opens).
   * Drawn once something was sent and the return count is known.
   */
  function funnelSteps(
    c: CampaignView,
    back: { customers: number; days: number } | null,
  ): FunnelStep[] | null {
    const f = c.figures;
    if (!back || f.sent === 0) return null;
    const audience = c.audienceSnapshot?.willReceive ?? f.recipients;
    return [
      {
        id: 'audience',
        label: m.campaigns_will_receive(),
        value: audience,
        display: formatCount(audience),
      },
      { id: 'sent', label: m.campaigns_status_sent(), value: f.sent, display: formatCount(f.sent) },
      {
        id: 'back',
        label: m.mkt_u4_campaigns_came_back(),
        value: back.customers,
        display: formatCount(back.customers),
      },
    ];
  }

  function audienceFacts(snap: NonNullable<CampaignView['audienceSnapshot']>): Fact[] {
    return [
      {
        id: 'will',
        label: m.campaigns_will_receive(),
        value: formatCount(snap.willReceive),
      },
      ...exclusionRows(snap.excluded, null)
        .filter((r) => r.value > 0)
        .map((r) => ({ id: r.id, label: r.label, value: formatCount(r.value) })),
    ];
  }

  function overflowActions(c: CampaignView) {
    return c.status === 'draft' || TERMINAL.includes(c.status)
      ? [
          {
            label: m.common_delete(),
            icon: 'trash' as const,
            variant: 'destructive' as const,
            onSelect: () => (confirm = 'delete'),
          },
        ]
      : [];
  }

  function reasons(c: CampaignView): BarListItem[] {
    const f = c.figures;
    const rows = [
      {
        id: 'provider',
        label: m.campaigns_why_provider(),
        value: f.failedProvider,
        tone: 'destructive' as const,
      },
      {
        id: 'unavailable',
        label: m.campaigns_why_unavailable(),
        value: f.failedUnavailable,
        tone: 'destructive' as const,
      },
      {
        id: 'unknown',
        label: m.campaigns_why_unknown(),
        value: f.failedUnknown,
        tone: 'destructive' as const,
      },
      {
        id: 'consent',
        label: m.campaigns_why_no_consent(),
        value: f.excludedNoConsent,
        tone: 'muted' as const,
      },
      {
        id: 'unsub',
        label: m.campaigns_why_unsubscribed(),
        value: f.excludedUnsubscribed,
        tone: 'muted' as const,
      },
      {
        id: 'noemail',
        label: m.campaigns_why_no_email(),
        value: f.excludedNoEmail,
        tone: 'muted' as const,
      },
      {
        id: 'freq',
        label: m.campaigns_why_recent(),
        value: f.excludedFrequencyCap,
        tone: 'muted' as const,
      },
      {
        id: 'inactive',
        label: m.campaigns_why_inactive(),
        value: f.excludedInactive,
        tone: 'muted' as const,
      },
    ];
    return rows.filter((r) => r.value > 0).map((r) => ({ ...r, display: formatCount(r.value) }));
  }

  // ——— actions ———
  type Action = 'resume' | 'cancel' | 'unschedule' | 'delete';
  let confirm = $state<Action | null>(null);
  let busy = $state(false);
  let actionError = $state<string | null>(null);
  const CONFIRM = $derived<
    Record<Action, { title: string; body: string; label: string; tone: 'primary' | 'destructive' }>
  >({
    resume: {
      title: m.campaigns_resume_title(),
      body: m.campaigns_resume_body(),
      label: m.campaigns_resume(),
      tone: 'primary',
    },
    cancel: {
      title: m.campaigns_stop_title(),
      body: m.campaigns_stop_body(),
      label: m.campaigns_stop_sending(),
      tone: 'destructive',
    },
    unschedule: {
      title: m.campaigns_unschedule_title(),
      body: m.campaigns_unschedule_body(),
      label: m.campaigns_unschedule(),
      tone: 'primary',
    },
    delete: {
      title: m.campaigns_delete_title(),
      body: m.campaigns_delete_body(),
      label: m.common_delete(),
      tone: 'destructive',
    },
  });
  async function run(a: Action) {
    if (!p || busy) return;
    busy = true;
    actionError = null;
    try {
      if (a === 'resume') await resumeCampaign(client, p.businessId, id);
      if (a === 'cancel') await cancelCampaign(client, p.businessId, id);
      if (a === 'unschedule') await unscheduleCampaign(client, p.businessId, id);
      if (a === 'delete') await deleteCampaign(client, p.businessId, id);
      await invalidateCampaigns(queryClient, p.businessId);
      confirm = null;
      if (a === 'delete') {
        toast.success(m.campaigns_deleted_toast());
        await goto(`${p.tenant}/campaigns`, { replaceState: true });
      }
    } catch (e) {
      actionError = toPresentedError(e).message;
      confirm = null;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head
  ><title
    >{p
      ? m.campaigns_head_sub_business({
          page: q.data?.campaign.name ?? m.campaigns_campaign(),
          business: p.businessName,
        })
      : m.campaigns_head_sub({ page: q.data?.campaign.name ?? m.campaigns_campaign() })}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.campaigns_campaign()}
      back={{ href: `${p.tenant}/campaigns`, label: m.campaigns_title() }}
    />
    <CampaignsGate page={p} {access} />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <SectionView
      state={section}
      noun={m.campaigns_noun_campaign()}
      onRetry={() => q.refetch()}
      retrying={q.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <PageHeader
            title={m.campaigns_campaign()}
            back={{ href: `${p.tenant}/campaigns`, label: m.campaigns_title() }}
          />
          <KpiGrid label={m.campaigns_campaign()} loading>
            {#snippet lead()}<Kpi
                emphasis="lead"
                label={m.campaigns_status_sent()}
                loading
              />{/snippet}
            <Kpi label={m.campaigns_status_failed()} loading />
            <Kpi label={m.campaigns_fig_waiting()} loading />
          </KpiGrid>
          <Section title={m.campaigns_seg_rule_status()} loading>
            <Skeleton class="h-40 w-full max-w-xl" />
          </Section>
        </div>
      {/snippet}
      {#snippet empty()}
        <PageEmpty kind="filtered" title={m.campaigns_not_found()} />
      {/snippet}
      {#snippet data(d)}
        {@const c = d.campaign}
        {@const s = campaignStatus(c.status)}
        {@const detail = statusDetail(c, tz)}
        {@const f = c.figures}
        {@const before = beforeSend(c)}
        {@const why = reasons(c)}
        {@const funnel = funnelSteps(c, d.cameBack)}
        {@const overflow = overflowActions(c)}
        <div class="flex flex-col gap-10">
          <PageHeader
            title={c.name}
            back={{ href: `${p.tenant}/campaigns`, label: m.campaigns_title() }}
          >
            {#snippet status()}<Badge tone={s.tone}>{s.label}</Badge>{/snippet}
            {#snippet meta()}
              <span class="tabular-nums" data-testid="status-detail"
                >{[detail, audienceOf(c), m.campaigns_email()].filter(Boolean).join(' · ')}</span
              >
            {/snippet}
            {#snippet actions()}
              {#if c.status === 'scheduled'}
                <Button variant="outline" onclick={() => (confirm = 'unschedule')}
                  >{m.campaigns_unschedule()}</Button
                >
              {/if}
              {#if c.status === 'sending' || c.status === 'paused' || c.status === 'scheduled'}
                <Button variant="outline" onclick={() => (confirm = 'cancel')}
                  ><Icon name="stop" size={16} />{m.campaigns_stop()}</Button
                >
              {/if}
              {#if c.status === 'paused'}
                <Button onclick={() => (confirm = 'resume')}
                  ><Icon name="start" size={16} />{m.campaigns_resume()}</Button
                >
              {/if}
              {#if overflow.length}
                <RowActions actions={overflow} label={c.name} />
              {/if}
            {/snippet}
          </PageHeader>

          {#if c.status === 'paused'}
            <Alert tone="warning" title={m.campaigns_status_paused()}>{pauseReason(c, tz)}</Alert>
          {/if}
          {#if actionError}<Alert tone="destructive" title={m.campaigns_action_failed()}
              >{actionError}</Alert
            >{/if}

          {#if before}
            <p class="text-sm text-muted-foreground">{m.mkt_u4_campaigns_counted_later()}</p>
          {:else}
            <KpiGrid label={m.campaigns_fig_label({ name: c.name })}>
              {#snippet lead()}
                <Kpi
                  emphasis="lead"
                  label={m.campaigns_status_sent()}
                  value={formatCount(f.sent)}
                  sub={f.recipients
                    ? m.campaigns_fig_of_recipients({ count: formatCount(f.recipients) })
                    : null}
                />
              {/snippet}
              {#if d.cameBack}
                <Kpi
                  label={m.mkt_u4_campaigns_came_back()}
                  value={formatCount(d.cameBack.customers)}
                  sub={d.cameBack.open
                    ? m.mkt_u4_campaigns_came_back_open({ days: d.cameBack.days })
                    : m.mkt_u4_campaigns_came_back_sub({ days: d.cameBack.days })}
                />
              {/if}
              {#if f.failed > 0}
                <Kpi
                  label={m.campaigns_status_failed()}
                  value={formatCount(f.failed)}
                  tone="destructive"
                  sub={m.campaigns_fig_not_delivered_provider()}
                />
              {:else}
                <Kpi label={m.campaigns_status_failed()} quietLine={m.mkt_u4_campaigns_none_failed()} />
              {/if}
              {#if f.excludedAtSend > 0}
                <Kpi
                  label={m.campaigns_fig_excluded_send()}
                  value={formatCount(f.excludedAtSend)}
                  sub={m.campaigns_fig_consent_changed()}
                />
              {/if}
              {#if waitingOf(c) > 0}
                <Kpi
                  label={m.campaigns_fig_waiting()}
                  value={formatCount(waitingOf(c))}
                  tone="warning"
                  sub={f.deferred > 0
                    ? m.campaigns_fig_held({ count: formatCount(f.deferred) })
                    : null}
                />
              {/if}
            </KpiGrid>
          {/if}

          {#if funnel}
            <Section
              title={m.mkt_u4_campaigns_funnel_title()}
              description={m.mkt_u4_campaigns_funnel_desc({ days: d.cameBack?.days ?? 14 })}
            >
              <FunnelChart
                label={m.mkt_u4_campaigns_funnel_title()}
                steps={funnel}
                valueLabel={m.campaigns_customers()}
              />
              {#snippet footnote()}{m.mkt_u4_campaigns_funnel_note()}{/snippet}
            </Section>
          {/if}

          <div
            class="grid items-start gap-x-12 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"
          >
            <div class="flex min-w-0 flex-col gap-10">
              <Section title={m.campaigns_seg_rule_status()}>
                <StatusTimeline steps={steps(c)} label={m.campaigns_status_history()} />
              </Section>
              {#if why.length > 0}
                <Section title={m.campaigns_not_delivered()}>
                  <BarList
                    label={m.campaigns_not_delivered_label()}
                    items={why}
                    total={c.figures.recipients}
                  />
                </Section>
              {/if}
              {#if c.audienceSnapshot}
                <Section title={m.campaigns_audience_started()}>
                  <FactList
                    label={m.campaigns_audience_started()}
                    facts={audienceFacts(c.audienceSnapshot)}
                  />
                </Section>
              {/if}
            </div>
            <Section title={m.campaigns_message()}>
              {#if preview.isError}
                <ErrorState
                  message={m.campaigns_preview_error()}
                  onRetry={() => preview.refetch()}
                  retrying={preview.isFetching}
                />
              {:else}
                <EmailPreview
                  html={preview.data?.html ?? null}
                  subject={c.subject ?? ''}
                  fromName={c.fromName ?? p.businessName}
                  loading={preview.isFetching}
                />
              {/if}
            </Section>
          </div>
        </div>
      {/snippet}
    </SectionView>
  </div>

  {#if confirm}
    {@const cfg = CONFIRM[confirm]}
    <ConfirmDialog
      open={true}
      title={cfg.title}
      description={cfg.body}
      confirmLabel={cfg.label}
      tone={cfg.tone}
      busy={busy}
      onConfirm={() => run(confirm!)}
      onCancel={() => (confirm = null)}
    />
  {/if}
{/if}
