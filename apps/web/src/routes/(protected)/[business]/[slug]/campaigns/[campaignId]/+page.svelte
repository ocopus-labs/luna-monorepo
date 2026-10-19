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
    FigureStrip,
    Icon,
    Skeleton,
    StatusTimeline,
    toast,
    type Figure,
    type StatusStep,
  } from '@ocopus/ui';
  import { BarList, type BarListItem } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { campaignsPage } from '$lib/campaigns/access';
  import CampaignsNotice from '$lib/campaigns/CampaignsNotice.svelte';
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

  function figures(c: CampaignView): { lead: Figure; rest: Figure[] } {
    const f = c.figures;
    const waiting = f.pending + f.sending + f.deferred;
    const before =
      c.status === 'draft' || c.status === 'scheduled' || (f.recipients === 0 && !c.sendStartedAt);
    return {
      lead: {
        id: 'sent',
        label: m.campaigns_status_sent(),
        value: before ? '—' : formatCount(f.sent),
        hint: before
          ? m.campaigns_fig_counted_later()
          : f.recipients
            ? m.campaigns_fig_of_recipients({ count: formatCount(f.recipients) })
            : null,
      },
      rest: [
        {
          id: 'failed',
          label: m.campaigns_status_failed(),
          value: before ? '—' : formatCount(f.failed),
          tone: f.failed > 0 ? 'destructive' : 'default',
          hint: f.failed > 0 ? m.campaigns_fig_not_delivered_provider() : null,
        },
        {
          id: 'excluded',
          label: m.campaigns_fig_excluded_send(),
          value: before ? '—' : formatCount(f.excludedAtSend),
          hint: before ? null : m.campaigns_fig_consent_changed(),
        },
        {
          id: 'waiting',
          label: m.campaigns_fig_waiting(),
          value: before ? '—' : formatCount(waiting),
          hint: f.deferred > 0 ? m.campaigns_fig_held({ count: formatCount(f.deferred) }) : null,
        },
        {
          id: 'opened',
          label: m.campaigns_fig_opened(),
          value: '—',
          hint: m.campaigns_fig_not_tracked(),
          title: m.campaigns_fig_opens_hint(),
        },
      ],
    };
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
{:else}
  <div class="flex flex-col gap-8 pb-28 sm:pb-8">
    <Button
      variant="ghost"
      size="sm"
      href={`${p.tenant}/campaigns`}
      class="-ml-3 self-start text-muted-foreground"
      ><Icon name="arrow-left" size={16} />{m.campaigns_title()}</Button
    >
    {#if !access.read}
      <CampaignsNotice page={p} {access} />
    {:else}
      <SectionView
        state={section}
        noun={m.campaigns_noun_campaign()}
        onRetry={() => q.refetch()}
        retrying={q.isFetching}
      >
        {#snippet loading()}
          <div class="flex flex-col gap-6">
            <Skeleton class="h-9 w-72" /><Skeleton class="h-12 w-full max-w-2xl" /><Skeleton
              class="h-40 w-full max-w-xl"
            />
          </div>
        {/snippet}
        {#snippet empty()}<p class="text-sm text-muted-foreground">
            {m.campaigns_not_found()}
          </p>{/snippet}
        {#snippet data(d)}
          {@const c = d.campaign}
          {@const s = campaignStatus(c.status)}
          {@const detail = statusDetail(c, tz)}
          {@const fig = figures(c)}
          {@const why = reasons(c)}
          <div class="flex flex-col gap-8">
            <header class="flex flex-wrap items-start justify-between gap-4">
              <div class="flex min-w-0 flex-col gap-2">
                <h1
                  class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground"
                >
                  {c.name}
                </h1>
                <div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  <Badge tone={s.tone}>{s.label}</Badge>
                  {#if detail}<span class="tabular-nums" data-testid="status-detail">{detail}</span
                    >{/if}
                  <span aria-hidden="true">·</span>
                  <span
                    >{c.segmentDeleted
                      ? m.campaigns_seg_deleted()
                      : c.segment
                        ? c.segment.name
                        : m.campaigns_all_customers()}</span
                  >
                  <span aria-hidden="true">·</span><span>{m.campaigns_email()}</span>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                {#if c.status === 'paused'}
                  <Button onclick={() => (confirm = 'resume')}
                    ><Icon name="start" size={16} />{m.campaigns_resume()}</Button
                  >
                {/if}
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
                {#if c.status === 'draft' || TERMINAL.includes(c.status)}
                  <Button variant="destructive-ghost" onclick={() => (confirm = 'delete')}
                    ><Icon name="trash" size={16} />{m.common_delete()}</Button
                  >
                {/if}
              </div>
            </header>

            {#if c.status === 'paused'}
              <Alert tone="warning" title={m.campaigns_status_paused()}>{pauseReason(c, tz)}</Alert>
            {/if}
            {#if actionError}<Alert tone="destructive" title={m.campaigns_action_failed()}
                >{actionError}</Alert
              >{/if}

            <FigureStrip
              label={m.campaigns_fig_label({ name: c.name })}
              lead={fig.lead}
              figures={fig.rest}
            />

            <div
              class="grid items-start gap-x-12 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"
            >
              <div class="flex min-w-0 flex-col gap-10">
                <section class="flex flex-col gap-4" aria-labelledby="st-h">
                  <h2 id="st-h" class="text-base font-semibold text-foreground">
                    {m.campaigns_seg_rule_status()}
                  </h2>
                  <StatusTimeline steps={steps(c)} label={m.campaigns_status_history()} />
                </section>
                {#if why.length > 0}
                  <section class="flex flex-col gap-3" aria-labelledby="why-h">
                    <h2 id="why-h" class="text-base font-semibold text-foreground">
                      {m.campaigns_not_delivered()}
                    </h2>
                    <BarList
                      label={m.campaigns_not_delivered_label()}
                      items={why}
                      total={c.figures.recipients}
                    />
                  </section>
                {/if}
                {#if c.audienceSnapshot}
                  {@const snap = c.audienceSnapshot}
                  <section class="flex flex-col gap-3" aria-labelledby="aud-h">
                    <h2 id="aud-h" class="text-base font-semibold text-foreground">
                      {m.campaigns_audience_started()}
                    </h2>
                    <dl class="divide-y border-y text-sm">
                      <div class="flex justify-between gap-4 py-2.5">
                        <dt class="text-foreground">{m.campaigns_will_receive()}</dt>
                        <dd class="font-medium text-foreground tabular-nums">
                          {formatCount(snap.willReceive)}
                        </dd>
                      </div>
                      {#each exclusionRows(snap.excluded, null).filter((r) => r.value > 0) as r (r.id)}
                        <div class="flex justify-between gap-4 py-2.5">
                          <dt class="text-muted-foreground">{r.label}</dt>
                          <dd class="text-muted-foreground tabular-nums">{formatCount(r.value)}</dd>
                        </div>
                      {/each}
                    </dl>
                  </section>
                {/if}
              </div>
              <section class="flex flex-col gap-3" aria-labelledby="msg-h">
                <h2 id="msg-h" class="text-base font-semibold text-foreground">
                  {m.campaigns_message()}
                </h2>
                {#if preview.isError}
                  <Alert tone="destructive" title={m.campaigns_preview_error()}>
                    {toPresentedError(preview.error).message}
                    <Button variant="link" class="px-1" onclick={() => preview.refetch()}
                      >{m.common_retry()}</Button
                    >
                  </Alert>
                {:else}
                  <EmailPreview
                    html={preview.data?.html ?? null}
                    subject={c.subject ?? ''}
                    fromName={c.fromName ?? p.businessName}
                    loading={preview.isFetching}
                  />
                {/if}
              </section>
            </div>
          </div>
        {/snippet}
      </SectionView>
    {/if}
  </div>

  {#if confirm}
    {@const cfg = CONFIRM[confirm]}
    <ConfirmDialog
      open={true}
      title={cfg.title}
      description={cfg.body}
      confirmLabel={cfg.label}
      tone={cfg.tone}
      {busy}
      onConfirm={() => run(confirm!)}
      onCancel={() => (confirm = null)}
    />
  {/if}
{/if}
