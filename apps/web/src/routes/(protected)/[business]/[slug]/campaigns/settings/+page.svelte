<script lang="ts">
  import {
    campaignKeys,
    fetchCampaignSettings,
    formatCount,
    invalidateCampaigns,
    timeZoneLabel,
    toPresentedError,
    toSectionState,
    updateCampaignSettings,
    type CampaignSettings,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    CAMPAIGN_DAILY_CAP_MAX,
    CAMPAIGN_FREQUENCY_CAP_LIMITS,
    CAMPAIGN_SEND_WINDOW_LIMITS,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    FormFooter,
    FormSkeleton,
    Icon,
    Input,
    PageHeader,
    PageTabs,
    Select,
    SettingRow,
    SettingsGroup,
    Textarea,
    TimeInput,
    toast,
  } from '@ocopus/ui';
  import { campaignsPage, campaignsTabs } from '$lib/campaigns/access';
  import CampaignsGate from '$lib/campaigns/CampaignsGate.svelte';
  import { minutesOf } from '$lib/campaigns/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Settings → Campaigns (customers-brief §2.4, §6.7, D14): the send window in
   * business time, the frequency cap, the daily cap and the sender details
   * the footer needs. Limits can be tightened, never removed; the server
   * enforces the same bounds.
   *
   * UI-4e (Settings form): called "Email settings" in the tabs (it was the
   * vague "Sending"); label/description rows on `SettingsGroup` /
   * `SettingRow`, the frequency cap read as one rule ("At most 1 email · in
   * any 7 days"), one sticky `FormFooter` with the changes in words.
   */
  let { data }: PageProps = $props();
  const p = $derived(campaignsPage(data));
  const access = $derived(data.campaigns);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const q = createQuery(() => ({
    queryKey: campaignKeys.settings(p?.businessId ?? ''),
    queryFn: () => fetchCampaignSettings(client, p!.businessId),
    enabled: !!p && !!access?.settings,
  }));
  const section = $derived(toSectionState(q));

  interface Draft {
    start: string;
    end: string;
    count: string;
    days: string;
    dailyCap: string;
    fromName: string;
    replyTo: string;
    postalAddress: string;
  }
  let d = $state<Draft | null>(null);
  let initial = $state('');
  $effect.pre(() => {
    const s = q.data;
    if (!s) return;
    const next = draftOf(s);
    if (JSON.stringify(next) !== initial) {
      d = next;
      initial = JSON.stringify(next);
    }
  });
  function draftOf(s: CampaignSettings): Draft {
    return {
      start: s.settings.sendWindow.start,
      end: s.settings.sendWindow.end,
      count: String(s.settings.frequencyCap.count),
      days: String(s.settings.frequencyCap.days),
      dailyCap: String(s.settings.dailyCap),
      fromName: s.settings.fromName ?? '',
      replyTo: s.settings.replyTo ?? '',
      postalAddress: s.settings.postalAddress ?? '',
    };
  }
  const dirty = $derived(!!d && JSON.stringify(d) !== initial);
  const tabsList = $derived(p && access ? campaignsTabs(p, access, 'settings') : []);
  /** Fields that differ from the saved settings (FormFooter, in words). */
  const changes = $derived.by(() => {
    if (!d || !initial) return 0;
    const before = JSON.parse(initial) as Draft;
    return (Object.keys(d) as (keyof Draft)[]).filter((k) => d![k] !== before[k]).length;
  });
  let tried = $state(false);
  const F = CAMPAIGN_FREQUENCY_CAP_LIMITS;
  const W = CAMPAIGN_SEND_WINDOW_LIMITS;

  const errors = $derived.by(() => {
    const e: Partial<Record<keyof Draft, string>> = {};
    if (!d) return e;
    const s = minutesOf(d.start);
    const en = minutesOf(d.end);
    if (s === null || en === null || s < minutesOf(W.earliest)! || en > minutesOf(W.latest)!) {
      e.start = m.campaigns_set_err_window({ earliest: W.earliest, latest: W.latest });
    } else if (en - s < 60) e.start = m.campaigns_set_err_hour();
    const days = Number(d.days);
    if (!Number.isInteger(days) || days < F.minDays || days > F.maxDays)
      e.days = m.campaigns_seg_err_days({ min: F.minDays, max: F.maxDays });
    const cap = Number(d.dailyCap);
    if (!Number.isInteger(cap) || cap < 1 || cap > CAMPAIGN_DAILY_CAP_MAX)
      e.dailyCap = m.campaigns_err_between({ min: 1, max: formatCount(CAMPAIGN_DAILY_CAP_MAX) });
    if (d.replyTo.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.replyTo.trim()))
      e.replyTo = m.campaigns_set_err_reply();
    return e;
  });

  let busy = $state(false);
  let formError = $state<string | null>(null);
  async function save(e?: SubmitEvent) {
    e?.preventDefault();
    tried = true;
    if (!p || !d || busy || Object.keys(errors).length) return;
    busy = true;
    formError = null;
    try {
      const saved = await updateCampaignSettings(client, p.businessId, {
        sendWindow: { start: d.start, end: d.end },
        frequencyCap: { count: Number(d.count), days: Number(d.days) },
        dailyCap: Number(d.dailyCap),
        fromName: d.fromName.trim() || null,
        replyTo: d.replyTo.trim() || null,
        postalAddress: d.postalAddress.trim() || null,
      });
      queryClient.setQueryData(campaignKeys.settings(p.businessId), saved);
      await invalidateCampaigns(queryClient, p.businessId);
      initial = '';
      tried = false;
      toast.success(m.campaigns_set_saved());
    } catch (err) {
      formError = toPresentedError(err).message;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head
  ><title
    >{p
      ? m.campaigns_head_sub_business({
          page: m.mkt_u4_campaigns_tab_settings(),
          business: p.businessName,
        })
      : m.campaigns_head_sub({ page: m.mkt_u4_campaigns_tab_settings() })}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-10 pb-8">
    <PageHeader title={m.campaigns_title()} description={m.campaigns_set_lead()}>
      {#snippet tabs()}
        {#if tabsList.length}<PageTabs label={m.campaigns_title()} tabs={tabsList} />{/if}
      {/snippet}
    </PageHeader>
    {#if !access.settings}
      <CampaignsGate page={p} {access} />
    {:else}
      <SectionView
        state={section}
        noun={m.campaigns_noun_settings()}
        onRetry={() => q.refetch()}
        retrying={q.isFetching}
      >
        {#snippet loading()}<FormSkeleton rows={6} />{/snippet}
        {#snippet empty()}<span></span>{/snippet}
        {#snippet data(s)}
          {#if d}
            {@const zone = timeZoneLabel(s.timezone)}
            {@const disabled = !access.editSettings || busy}
            <form onsubmit={save} novalidate class="flex flex-col gap-8">
              {#if !s.senderComplete}
                <Alert tone="warning" title={m.campaigns_set_address_title()}>
                  {m.campaigns_set_address_body()}
                </Alert>
              {/if}
              {#if !access.editSettings}
                <p class="flex items-center gap-2 text-sm text-muted-foreground">
                  <Icon name="eye" size={16} />{m.mkt_u4_campaigns_set_read_only()}
                </p>
              {/if}

              <SettingsGroup
                id="window"
                title={m.campaigns_set_window_title()}
                description={m.mkt_u4_campaigns_set_window_desc({
                  earliest: W.earliest,
                  latest: W.latest,
                  zone,
                })}
              >
                <SettingRow label={m.campaigns_set_from()} {disabled} error={errors.start}>
                  {#snippet control()}
                    <TimeInput
                      bind:value={d!.start}
                      min={W.earliest}
                      max={W.latest}
                      {disabled}
                      class="w-32"
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow label={m.campaigns_set_until()} {disabled}>
                  {#snippet control()}
                    <TimeInput
                      bind:value={d!.end}
                      min={W.earliest}
                      max={W.latest}
                      {disabled}
                      class="w-32"
                    />
                  {/snippet}
                </SettingRow>
              </SettingsGroup>

              <SettingsGroup
                id="frequency"
                title={m.campaigns_set_per_customer()}
                description={m.campaigns_set_per_customer_desc()}
              >
                <SettingRow label={m.mkt_u4_campaigns_set_emails()} {disabled}>
                  {#snippet control()}
                    <Select
                      bind:value={d!.count}
                      {disabled}
                      class="w-36"
                      options={[
                        { value: '1', label: m.campaigns_n_emails({ count: 1 }) },
                        { value: '2', label: m.campaigns_n_emails({ count: 2 }) },
                      ]}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  indent
                  label={m.mkt_u4_campaigns_set_in_days()}
                  description={m.mkt_u4_campaigns_set_in_days_desc({
                    min: F.minDays,
                    max: F.maxDays,
                  })}
                  {disabled}
                  error={errors.days}
                >
                  {#snippet control()}
                    <span class="flex items-center gap-2">
                      <Input
                        bind:value={d!.days}
                        inputmode="numeric"
                        class="w-20 text-right tabular-nums"
                        {disabled}
                      />
                      <span class="text-sm text-muted-foreground">{m.mkt_u4_campaigns_days()}</span>
                    </span>
                  {/snippet}
                </SettingRow>
              </SettingsGroup>

              <SettingsGroup
                id="daily"
                title={m.campaigns_set_daily_title()}
                description={m.campaigns_set_daily_desc()}
              >
                <SettingRow label={m.campaigns_set_per_day()} {disabled} error={errors.dailyCap}>
                  {#snippet control()}
                    <Input
                      bind:value={d!.dailyCap}
                      inputmode="numeric"
                      class="w-28 text-right tabular-nums"
                      {disabled}
                    />
                  {/snippet}
                </SettingRow>
              </SettingsGroup>

              <SettingsGroup
                id="sender"
                title={m.campaigns_set_sender()}
                description={m.campaigns_set_sender_desc()}
              >
                <SettingRow
                  layout="stacked"
                  label={m.campaigns_set_from_name()}
                  description={m.campaigns_set_from_name_hint()}
                  {disabled}
                >
                  {#snippet control()}
                    <Input
                      bind:value={d!.fromName}
                      maxlength={80}
                      placeholder={p.businessName}
                      {disabled}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  layout="stacked"
                  label={m.campaigns_set_reply_to()}
                  description={m.campaigns_set_reply_hint()}
                  {disabled}
                  error={errors.replyTo}
                >
                  {#snippet control()}
                    <Input
                      bind:value={d!.replyTo}
                      type="email"
                      maxlength={254}
                      placeholder="hello@yourcafe.in"
                      {disabled}
                    />
                  {/snippet}
                </SettingRow>
                <SettingRow
                  layout="stacked"
                  label={m.campaigns_set_postal()}
                  description={s.effectivePostalAddress && !d.postalAddress
                    ? m.campaigns_set_postal_empty()
                    : m.campaigns_set_postal_hint()}
                  {disabled}
                >
                  {#snippet control()}
                    <Textarea
                      bind:value={d!.postalAddress}
                      rows={2}
                      maxlength={300}
                      placeholder={s.effectivePostalAddress ?? ''}
                      {disabled}
                    />
                  {/snippet}
                </SettingRow>
              </SettingsGroup>

              {#if access.editSettings}
                <FormFooter
                  {changes}
                  saving={busy}
                  error={formError ??
                    (tried && Object.keys(errors).length ? m.settings_save_unsaved() : null)}
                  onSave={() => void save()}
                  onDiscard={() => q.data && (d = draftOf(q.data))}
                />
              {/if}
            </form>
          {/if}
        {/snippet}
      </SectionView>
    {/if}
  </div>
{/if}
