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
    Button,
    Field,
    Input,
    Select,
    Skeleton,
    Textarea,
    TimeInput,
    toast,
  } from '@ocopus/ui';
  import { campaignsPage } from '$lib/campaigns/access';
  import CampaignsHeader from '$lib/campaigns/CampaignsHeader.svelte';
  import CampaignsNotice from '$lib/campaigns/CampaignsNotice.svelte';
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
  async function save(e: SubmitEvent) {
    e.preventDefault();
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
      toast.success(m.campaigns_set_saved());
    } catch (err) {
      formError = toPresentedError(err).message;
    } finally {
      busy = false;
    }
  }
</script>

{#snippet row(title: string, description: string, body: import('svelte').Snippet)}
  <div class="grid gap-x-10 gap-y-3 py-6 md:grid-cols-[16rem_minmax(0,1fr)]">
    <div class="flex flex-col gap-1">
      <h2 class="text-sm font-semibold text-foreground">{title}</h2>
      <p class="text-sm leading-6 text-muted-foreground">{description}</p>
    </div>
    <div class="flex min-w-0 flex-col gap-4">{@render body()}</div>
  </div>
{/snippet}

<svelte:head
  ><title
    >{p
      ? m.campaigns_head_sub_business({
          page: m.campaigns_tab_sending(),
          business: p.businessName,
        })
      : m.campaigns_head_sub({ page: m.campaigns_tab_sending() })}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-6 pb-28 sm:pb-8">
    <CampaignsHeader page={p} {access} current="settings" lead={m.campaigns_set_lead()} />
    {#if !access.settings}
      <CampaignsNotice page={p} {access} />
    {:else}
      <SectionView
        state={section}
        noun={m.campaigns_noun_settings()}
        onRetry={() => q.refetch()}
        retrying={q.isFetching}
      >
        {#snippet loading()}
          <div class="flex flex-col divide-y">
            {#each [0, 1, 2, 3] as i (i)}
              <div class="grid gap-6 py-6 md:grid-cols-[16rem_1fr]">
                <Skeleton class="h-4 w-40" /><Skeleton class="h-10 w-72" />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}<span></span>{/snippet}
        {#snippet data(s)}
          {#if d}
            {@const zone = timeZoneLabel(s.timezone)}
            <form onsubmit={save} novalidate class="flex flex-col">
              {#if !s.senderComplete}
                <Alert tone="warning" title={m.campaigns_set_address_title()}>
                  {m.campaigns_set_address_body()}
                </Alert>
              {/if}
              {#if formError}<Alert tone="destructive" title={m.campaigns_save_error()}
                  >{formError}</Alert
                >{/if}
              <fieldset
                disabled={!access.editSettings || busy}
                class="flex flex-col divide-y border-b"
              >
                <legend class="sr-only">{m.campaigns_set_legend()}</legend>
                {#snippet windowBody()}
                  <div class="flex flex-wrap items-end gap-3">
                    <Field.Root invalid={!!errors.start} class="w-32">
                      <Field.Label>{m.campaigns_set_from()}</Field.Label>
                      <TimeInput bind:value={d!.start} min={W.earliest} max={W.latest} />
                    </Field.Root>
                    <Field.Root invalid={!!errors.start} class="w-32">
                      <Field.Label>{m.campaigns_set_until()}</Field.Label>
                      <TimeInput bind:value={d!.end} min={W.earliest} max={W.latest} />
                      {#if errors.start}<Field.Error>{errors.start}</Field.Error>{/if}
                    </Field.Root>
                    <span class="pb-2.5 text-sm text-muted-foreground">{zone}</span>
                  </div>
                {/snippet}
                {@render row(
                  m.campaigns_set_window_title(),
                  m.campaigns_set_window_desc({ earliest: W.earliest, latest: W.latest }),
                  windowBody,
                )}
                {#snippet freqBody()}
                  <div class="flex flex-wrap items-end gap-3">
                    <Field.Root class="w-40">
                      <Field.Label>{m.campaigns_set_at_most()}</Field.Label>
                      <Select
                        bind:value={d!.count}
                        options={[
                          { value: '1', label: m.campaigns_n_emails({ count: 1 }) },
                          { value: '2', label: m.campaigns_n_emails({ count: 2 }) },
                        ]}
                      />
                    </Field.Root>
                    <Field.Root invalid={!!errors.days} class="w-32">
                      <Field.Label>{m.campaigns_set_every_days()}</Field.Label>
                      <Input bind:value={d!.days} inputmode="numeric" />
                      {#if errors.days}<Field.Error>{errors.days}</Field.Error>{/if}
                    </Field.Root>
                  </div>
                {/snippet}
                {@render row(
                  m.campaigns_set_per_customer(),
                  m.campaigns_set_per_customer_desc(),
                  freqBody,
                )}
                {#snippet capBody()}
                  <Field.Root invalid={!!errors.dailyCap} class="w-40">
                    <Field.Label>{m.campaigns_set_per_day()}</Field.Label>
                    <Input bind:value={d!.dailyCap} inputmode="numeric" />
                    {#if errors.dailyCap}<Field.Error>{errors.dailyCap}</Field.Error>{/if}
                  </Field.Root>
                {/snippet}
                {@render row(m.campaigns_set_daily_title(), m.campaigns_set_daily_desc(), capBody)}
                {#snippet senderBody()}
                  <Field.Root>
                    <Field.Label>{m.campaigns_set_from_name()}</Field.Label>
                    <Input bind:value={d!.fromName} maxlength={80} placeholder={p.businessName} />
                    <Field.Description>{m.campaigns_set_from_name_hint()}</Field.Description>
                  </Field.Root>
                  <Field.Root invalid={!!errors.replyTo}>
                    <Field.Label>{m.campaigns_set_reply_to()}</Field.Label>
                    <Input
                      bind:value={d!.replyTo}
                      type="email"
                      maxlength={254}
                      placeholder="hello@yourcafe.in"
                    />
                    <Field.Description>{m.campaigns_set_reply_hint()}</Field.Description>
                    {#if errors.replyTo}<Field.Error>{errors.replyTo}</Field.Error>{/if}
                  </Field.Root>
                  <Field.Root>
                    <Field.Label>{m.campaigns_set_postal()}</Field.Label>
                    <Textarea
                      bind:value={d!.postalAddress}
                      rows={2}
                      maxlength={300}
                      placeholder={s.effectivePostalAddress ?? ''}
                    />
                    <Field.Description>
                      {s.effectivePostalAddress && !d!.postalAddress
                        ? m.campaigns_set_postal_empty()
                        : m.campaigns_set_postal_hint()}
                    </Field.Description>
                  </Field.Root>
                {/snippet}
                {@render row(m.campaigns_set_sender(), m.campaigns_set_sender_desc(), senderBody)}
              </fieldset>
              {#if access.editSettings}
                <div class="flex justify-end gap-2 pt-5">
                  <Button
                    variant="ghost"
                    type="button"
                    disabled={!dirty || busy}
                    onclick={() => q.data && (d = draftOf(q.data))}>{m.common_discard()}</Button
                  >
                  <Button type="submit" disabled={!dirty || busy || Object.keys(errors).length > 0}
                    >{busy ? m.common_saving() : m.common_save()}</Button
                  >
                </div>
              {/if}
            </form>
          {/if}
        {/snippet}
      </SectionView>
    {/if}
  </div>
{/if}
